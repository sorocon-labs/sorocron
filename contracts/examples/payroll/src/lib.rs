#![no_std]
//! # Batch payroll
//!
//! An employer funds this contract with a SEP-41 token and sets a list of
//! (recipient, amount) pairs. A monthly SoroCron job calls `pay()`, which
//! sends every recipient their amount in one run.
//!
//! `pay()` refuses to pay twice in the same period (checked from `last_paid`
//! and `period`), so a late or repeated keeper can't double-bill the
//! employer. If the contract's balance can't cover the whole payroll,
//! `pay()` reverts and pays nobody — partial payrolls would leave an
//! accounting nightmare.
//!
//! ```text
//! target:   <payroll>, function: pay, args: []
//! resolver: <payroll>           (true once the period has elapsed)
//! interval: 2592000             (30 days)
//! ```

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short,
    token::TokenClient, Address, Env, Symbol, Vec,
};

/// Upper bound on recipient count. Keeps `pay()` within one transaction's
/// resource limits.
pub const MAX_RECIPIENTS: u32 = 20;

const EMPLOYER: Symbol = symbol_short!("EMPLOYER");
const TOKEN: Symbol = symbol_short!("TOKEN");
const PERIOD: Symbol = symbol_short!("PERIOD");
const LAST_PAID: Symbol = symbol_short!("LASTPAID");
const RECIPIENTS: Symbol = symbol_short!("RECIPIENT");

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    TooManyRecipients = 1,
    NoRecipients = 2,
    NotDueYet = 3,
    InsufficientBalance = 4,
    InvalidAmount = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recipient {
    pub address: Address,
    pub amount: i128,
}

/// Summary of one successful payroll run.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayrollPaid {
    pub recipients: u32,
    pub total: i128,
}

/// Summary of a replacement recipient list.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecipientsSet {
    pub count: u32,
}

#[contract]
pub struct Payroll;

#[contractimpl]
impl Payroll {
    pub fn __constructor(env: Env, employer: Address, token: Address, period: u64) {
        env.storage().instance().set(&EMPLOYER, &employer);
        env.storage().instance().set(&TOKEN, &token);
        env.storage().instance().set(&PERIOD, &period);
        env.storage()
            .instance()
            .set(&RECIPIENTS, &Vec::<Recipient>::new(&env));
        env.storage().instance().extend_ttl(100_000, 500_000);
    }

    /// Replaces the recipient list. Employer only.
    pub fn set_recipients(env: Env, recipients: Vec<Recipient>) -> Result<(), Error> {
        let employer: Address = env.storage().instance().get(&EMPLOYER).unwrap();
        employer.require_auth();

        if recipients.len() > MAX_RECIPIENTS {
            return Err(Error::TooManyRecipients);
        }
        for r in recipients.iter() {
            if r.amount <= 0 {
                return Err(Error::InvalidAmount);
            }
        }
        env.storage().instance().set(&RECIPIENTS, &recipients);
        env.storage().instance().extend_ttl(100_000, 500_000);
        RecipientsSet {
            count: recipients.len(),
        }
        .publish(&env);
        Ok(())
    }

    /// Pays every recipient their amount. Permissionless.
    /// Refuses to run twice per period; refuses to pay anyone if the
    /// contract's balance can't cover the whole payroll.
    pub fn pay(env: Env) -> Result<u32, Error> {
        let period: u64 = env.storage().instance().get(&PERIOD).unwrap();
        let now = env.ledger().timestamp();
        let last_paid: Option<u64> = env.storage().instance().get(&LAST_PAID);
        if let Some(t) = last_paid {
            if now < t.saturating_add(period) {
                return Err(Error::NotDueYet);
            }
        }

        let recipients: Vec<Recipient> = env
            .storage()
            .instance()
            .get(&RECIPIENTS)
            .unwrap_or_else(|| Vec::new(&env));
        if recipients.is_empty() {
            return Err(Error::NoRecipients);
        }

        let mut total: i128 = 0;
        for r in recipients.iter() {
            total = total.checked_add(r.amount).ok_or(Error::InvalidAmount)?;
        }

        let token_addr: Address = env.storage().instance().get(&TOKEN).unwrap();
        let client = TokenClient::new(&env, &token_addr);
        let me = env.current_contract_address();
        if client.balance(&me) < total {
            return Err(Error::InsufficientBalance);
        }

        for r in recipients.iter() {
            client.transfer(&me, &r.address, &r.amount);
        }

        env.storage().instance().set(&LAST_PAID, &now);
        env.storage().instance().extend_ttl(100_000, 500_000);
        PayrollPaid {
            recipients: recipients.len(),
            total,
        }
        .publish(&env);
        Ok(recipients.len())
    }

    /// SoroCron resolver: `true` once the payroll is due and non-empty.
    pub fn should_run(env: Env, _job_id: u64) -> bool {
        let period: u64 = env.storage().instance().get(&PERIOD).unwrap();
        let now = env.ledger().timestamp();
        let last_paid: Option<u64> = env.storage().instance().get(&LAST_PAID);
        if let Some(t) = last_paid {
            if now < t.saturating_add(period) {
                return false;
            }
        }
        let recipients: Vec<Recipient> = env
            .storage()
            .instance()
            .get(&RECIPIENTS)
            .unwrap_or_else(|| Vec::new(&env));
        !recipients.is_empty()
    }

    pub fn recipients(env: Env) -> Vec<Recipient> {
        env.storage()
            .instance()
            .get(&RECIPIENTS)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn last_paid(env: Env) -> Option<u64> {
        env.storage().instance().get(&LAST_PAID)
    }

    pub fn period(env: Env) -> u64 {
        env.storage().instance().get(&PERIOD).unwrap()
    }
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::{
        Error, Payroll, PayrollClient, PayrollPaid, Recipient, RecipientsSet, MAX_RECIPIENTS,
    };
    use soroban_sdk::{
        testutils::{Address as _, Events as _},
        vec, Address, Event, Vec,
    };
    use sorocron_testkit::{Harness, JobParamsExt};

    const PERIOD: u64 = 2_592_000; // 30 days
    const ONE_TOKEN: i128 = 10_000_000; // 7-decimal SEP-41

    fn setup() -> (Harness, PayrollClient<'static>) {
        let h = Harness::new();
        let token_id = h.token.address.clone();
        let payroll_id = h.env.register(Payroll, (h.owner.clone(), token_id, PERIOD));
        let payroll = PayrollClient::new(&h.env, &payroll_id);
        (h, payroll)
    }

    #[test]
    fn pay_once_per_period() {
        let (h, payroll) = setup();
        let alice = Address::generate(&h.env);
        let bob = Address::generate(&h.env);

        payroll.set_recipients(&vec![
            &h.env,
            Recipient {
                address: alice.clone(),
                amount: ONE_TOKEN,
            },
            Recipient {
                address: bob.clone(),
                amount: 2 * ONE_TOKEN,
            },
        ]);
        h.sac.mint(&payroll.address, &(10 * ONE_TOKEN));

        assert_eq!(payroll.pay(), 2);
        assert_eq!(h.token.balance(&alice), ONE_TOKEN);
        assert_eq!(h.token.balance(&bob), 2 * ONE_TOKEN);

        // Second pay in the same period: rejected
        assert_eq!(payroll.try_pay(), Err(Ok(Error::NotDueYet)));

        // Advance one period
        h.advance(PERIOD);
        assert_eq!(payroll.pay(), 2);
        assert_eq!(h.token.balance(&alice), 2 * ONE_TOKEN);
        assert_eq!(h.token.balance(&bob), 4 * ONE_TOKEN);
    }

    #[test]
    fn publishes_recipient_set_and_payroll_paid_events() {
        let (h, payroll) = setup();
        let alice = Address::generate(&h.env);
        let bob = Address::generate(&h.env);
        let recipients = vec![
            &h.env,
            Recipient {
                address: alice,
                amount: ONE_TOKEN,
            },
            Recipient {
                address: bob,
                amount: 2 * ONE_TOKEN,
            },
        ];

        payroll.set_recipients(&recipients);
        let recipients_set = RecipientsSet { count: 2 }.to_xdr(&h.env, &payroll.address);
        let events = h.env.events().all().filter_by_contract(&payroll.address);
        let payroll_events = events.events();
        assert_eq!(payroll_events.len(), 1);
        assert!(payroll_events.contains(&recipients_set));

        h.sac.mint(&payroll.address, &(10 * ONE_TOKEN));
        payroll.pay();
        let paid = PayrollPaid {
            recipients: 2,
            total: 3 * ONE_TOKEN,
        }
        .to_xdr(&h.env, &payroll.address);
        let events = h.env.events().all().filter_by_contract(&payroll.address);
        let payroll_events = events.events();
        assert_eq!(payroll_events.len(), 1);
        assert!(payroll_events.contains(&paid));
    }

    #[test]
    fn underfunded_payroll_pays_nobody() {
        let (h, payroll) = setup();
        let alice = Address::generate(&h.env);
        let bob = Address::generate(&h.env);

        payroll.set_recipients(&vec![
            &h.env,
            Recipient {
                address: alice.clone(),
                amount: ONE_TOKEN,
            },
            Recipient {
                address: bob.clone(),
                amount: 2 * ONE_TOKEN,
            },
        ]);
        // Fund for only one of the two recipients
        h.sac.mint(&payroll.address, &ONE_TOKEN);

        assert_eq!(payroll.try_pay(), Err(Ok(Error::InsufficientBalance)));
        // Neither was paid
        assert_eq!(h.token.balance(&alice), 0);
        assert_eq!(h.token.balance(&bob), 0);
        // Contract still holds the original deposit
        assert_eq!(h.token.balance(&payroll.address), ONE_TOKEN);
    }

    #[test]
    fn recipient_changes_apply_next_period() {
        let (h, payroll) = setup();
        let alice = Address::generate(&h.env);
        let bob = Address::generate(&h.env);
        let carol = Address::generate(&h.env);

        payroll.set_recipients(&vec![
            &h.env,
            Recipient {
                address: alice.clone(),
                amount: ONE_TOKEN,
            },
            Recipient {
                address: bob.clone(),
                amount: ONE_TOKEN,
            },
        ]);
        h.sac.mint(&payroll.address, &(10 * ONE_TOKEN));
        payroll.pay();

        // Change recipients: drop bob, add carol
        payroll.set_recipients(&vec![
            &h.env,
            Recipient {
                address: alice.clone(),
                amount: ONE_TOKEN,
            },
            Recipient {
                address: carol.clone(),
                amount: 3 * ONE_TOKEN,
            },
        ]);

        h.advance(PERIOD);
        payroll.pay();

        // Bob: only the first period
        assert_eq!(h.token.balance(&bob), ONE_TOKEN);
        // Carol: only the second period
        assert_eq!(h.token.balance(&carol), 3 * ONE_TOKEN);
        // Alice: both periods
        assert_eq!(h.token.balance(&alice), 2 * ONE_TOKEN);
    }

    #[test]
    fn too_many_recipients_rejected() {
        let (h, payroll) = setup();
        let mut too_many: Vec<Recipient> = Vec::new(&h.env);
        for _ in 0..=MAX_RECIPIENTS {
            too_many.push_back(Recipient {
                address: Address::generate(&h.env),
                amount: ONE_TOKEN,
            });
        }
        assert_eq!(
            payroll.try_set_recipients(&too_many),
            Err(Ok(Error::TooManyRecipients))
        );
    }

    #[test]
    fn twenty_recipient_pay_runs_through_registry_within_limits() {
        let (h, payroll) = setup();
        let mut recipients = Vec::new(&h.env);
        let mut addresses = std::vec::Vec::new();
        for _ in 0..MAX_RECIPIENTS {
            let address = Address::generate(&h.env);
            addresses.push(address.clone());
            recipients.push_back(Recipient {
                address,
                amount: ONE_TOKEN,
            });
        }
        payroll.set_recipients(&recipients);
        h.sac
            .mint(&payroll.address, &(ONE_TOKEN * MAX_RECIPIENTS as i128));

        // The payroll is both the target and resolver. This exercises the
        // registry's resolver call and all twenty token transfers in one job.
        let params = h
            .params(&payroll.address, "pay", vec![&h.env], PERIOD)
            .with_resolver(&payroll.address);
        let job = h.create(&params);
        h.run(job);

        for address in addresses {
            assert_eq!(h.token.balance(&address), ONE_TOKEN);
        }

        // Soroban's current transaction envelope permits 100M instructions,
        // 100 ledger reads and 100 writes. Keep this regression test tied to
        // those limits so the documented cap cannot silently become unusable.
        let resources = h.env.cost_estimate().resources();
        assert!(resources.instructions < 100_000_000);
        assert!(resources.memory_read_entries + resources.disk_read_entries < 100);
        assert!(resources.write_entries < 100);
    }

    #[test]
    fn empty_payroll_rejected() {
        let (h, payroll) = setup();
        h.sac.mint(&payroll.address, &(10 * ONE_TOKEN));
        assert_eq!(payroll.try_pay(), Err(Ok(Error::NoRecipients)));
    }
}
