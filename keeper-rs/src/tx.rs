//! Building, assembling and signing Soroban contract calls.
//!
//! The flow for every call is: build an `InvokeHostFunction` transaction,
//! simulate it, then `assemble` the simulation's footprint, resource fee and
//! authorization entries into it, and `sign` it. When the keeper is also the
//! transaction source, its `require_auth` is satisfied by source-account
//! credentials and needs no separate auth-entry signature. When a channel
//! account is the source, simulation records an address-credential entry
//! for the keeper instead, which the keeper signs with `sign_auth_entry`.

use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use stellar_xdr::{
    AccountId, ContractId, DecoratedSignature, ExtensionPoint, Hash, HashIdPreimage,
    HashIdPreimageSorobanAuthorization, HostFunction, InvokeContractArgs, InvokeHostFunctionOp,
    Limits, Memo, MuxedAccount, Operation, OperationBody, Preconditions, PublicKey,
    RestoreFootprintOp, ScAddress, ScMapEntry, ScSymbol, ScVal, SequenceNumber, Signature,
    SignatureHint, SorobanAuthorizationEntry, SorobanCredentials, SorobanTransactionData,
    Transaction, TransactionEnvelope, TransactionExt, TransactionV1Envelope, Uint256, VecM,
    WriteXdr,
};

pub type Error = Box<dyn std::error::Error + Send + Sync>;

pub fn account_address(key: &SigningKey) -> ScVal {
    ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(key.verifying_key().to_bytes())),
    )))
}

/// The keeper's account as an `ScAddress`, to compare with credentials.
pub fn account_sc_address(key: &SigningKey) -> ScAddress {
    ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(
        key.verifying_key().to_bytes(),
    ))))
}

pub fn contract_address(id: [u8; 32]) -> ScAddress {
    ScAddress::Contract(ContractId(Hash(id)))
}

/// An unsigned call of `contract.function(args)` from `source` at `sequence`.
pub fn invoke(
    source: &SigningKey,
    sequence: i64,
    contract: [u8; 32],
    function: &str,
    args: Vec<ScVal>,
    inclusion_fee: u32,
) -> Result<Transaction, Error> {
    let op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: contract_address(contract),
                function_name: ScSymbol(function.try_into()?),
                args: args.try_into()?,
            }),
            auth: VecM::default(),
        }),
    };
    Ok(Transaction {
        source_account: MuxedAccount::Ed25519(Uint256(source.verifying_key().to_bytes())),
        fee: inclusion_fee,
        seq_num: SequenceNumber(sequence),
        cond: Preconditions::None,
        memo: Memo::None,
        operations: vec![op].try_into()?,
        ext: TransactionExt::V0,
    })
}

/// A `RestoreFootprint` from `source` at `sequence` that brings back the
/// archived entries in `data`'s read-write footprint. A simulation that
/// needs them returns both `data` and `resource_fee` in its restore
/// preamble; the transaction pays that on top of `inclusion_fee`.
pub fn restore_footprint(
    source: &SigningKey,
    sequence: i64,
    data: SorobanTransactionData,
    resource_fee: u64,
    inclusion_fee: u32,
) -> Result<Transaction, Error> {
    let op = Operation {
        source_account: None,
        body: OperationBody::RestoreFootprint(RestoreFootprintOp {
            ext: ExtensionPoint::V0,
        }),
    };
    Ok(Transaction {
        source_account: MuxedAccount::Ed25519(Uint256(source.verifying_key().to_bytes())),
        fee: inclusion_fee
            .checked_add(u32::try_from(resource_fee)?)
            .ok_or("fee overflow")?,
        seq_num: SequenceNumber(sequence),
        cond: Preconditions::None,
        memo: Memo::None,
        operations: vec![op].try_into()?,
        ext: TransactionExt::V1(data),
    })
}

/// The call with these authorization entries attached to its operation.
pub fn with_auth(
    mut tx: Transaction,
    auth: Vec<SorobanAuthorizationEntry>,
) -> Result<Transaction, Error> {
    let mut ops: Vec<Operation> = tx.operations.into();
    if let Some(Operation {
        body: OperationBody::InvokeHostFunction(op),
        ..
    }) = ops.first_mut()
    {
        op.auth = auth.try_into()?;
    }
    tx.operations = ops.try_into()?;
    Ok(tx)
}

/// Applies a simulation to a transaction: its footprint and resources, the
/// authorization entries it recorded, and the resource fee on top of the
/// inclusion fee already set.
pub fn assemble(
    tx: Transaction,
    data: SorobanTransactionData,
    auth: Vec<SorobanAuthorizationEntry>,
    min_resource_fee: u64,
) -> Result<Transaction, Error> {
    let mut tx = with_auth(tx, auth)?;
    let resource_fee = u32::try_from(min_resource_fee)?;
    tx.fee = tx.fee.checked_add(resource_fee).ok_or("fee overflow")?;
    tx.ext = TransactionExt::V1(data);
    Ok(tx)
}

/// What an address-credential authorization entry signs: the network, the
/// entry's nonce and expiry, and the invocation it authorizes.
pub fn auth_payload(
    entry: &SorobanAuthorizationEntry,
    passphrase: &str,
) -> Result<[u8; 32], Error> {
    let SorobanCredentials::Address(credentials) = &entry.credentials else {
        return Err("only address credentials are signed separately".into());
    };
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: Hash(network_id(passphrase)),
        nonce: credentials.nonce,
        signature_expiration_ledger: credentials.signature_expiration_ledger,
        invocation: entry.root_invocation.clone(),
    });
    Ok(Sha256::digest(preimage.to_xdr(Limits::none())?).into())
}

/// Signs an address-credential entry with `key`, valid through ledger
/// `valid_until`. The signature is the account contract's expected
/// `Vec<{ public_key, signature }>`. Source-account entries need no
/// signature and come back unchanged.
pub fn sign_auth_entry(
    mut entry: SorobanAuthorizationEntry,
    key: &SigningKey,
    passphrase: &str,
    valid_until: u32,
) -> Result<SorobanAuthorizationEntry, Error> {
    let SorobanCredentials::Address(credentials) = &mut entry.credentials else {
        return Ok(entry);
    };
    credentials.signature_expiration_ledger = valid_until;
    let payload = auth_payload(&entry, passphrase)?;
    let signature = key.sign(&payload).to_bytes();
    let symbol =
        |name: &str| -> Result<ScVal, Error> { Ok(ScVal::Symbol(ScSymbol(name.try_into()?))) };
    // Map keys in order: `public_key` sorts before `signature`.
    let fields = vec![
        ScMapEntry {
            key: symbol("public_key")?,
            val: ScVal::Bytes(key.verifying_key().to_bytes().to_vec().try_into()?),
        },
        ScMapEntry {
            key: symbol("signature")?,
            val: ScVal::Bytes(signature.to_vec().try_into()?),
        },
    ];
    let SorobanCredentials::Address(credentials) = &mut entry.credentials else {
        unreachable!("checked above");
    };
    credentials.signature =
        ScVal::Vec(Some(vec![ScVal::Map(Some(fields.try_into()?))].try_into()?));
    Ok(entry)
}

pub fn network_id(passphrase: &str) -> [u8; 32] {
    Sha256::digest(passphrase.as_bytes()).into()
}

/// Signs the transaction for the network and wraps it in an envelope.
pub fn sign(
    tx: Transaction,
    key: &SigningKey,
    passphrase: &str,
) -> Result<TransactionEnvelope, Error> {
    let unsigned = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: tx.clone(),
        signatures: VecM::default(),
    });
    let hash = unsigned.hash(network_id(passphrase))?;
    let signature = key.sign(&hash);
    let public = key.verifying_key().to_bytes();
    let decorated = DecoratedSignature {
        hint: SignatureHint([public[28], public[29], public[30], public[31]]),
        signature: Signature(signature.to_bytes().to_vec().try_into()?),
    };
    Ok(TransactionEnvelope::Tx(TransactionV1Envelope {
        tx,
        signatures: vec![decorated].try_into()?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Verifier;
    use stellar_xdr::{LedgerFootprint, SorobanResources, SorobanTransactionDataExt};

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[3u8; 32])
    }

    #[test]
    fn builds_a_contract_call() {
        let tx = invoke(&key(), 42, [5u8; 32], "execute", vec![ScVal::U64(7)], 100).unwrap();
        assert_eq!(tx.seq_num, SequenceNumber(42));
        assert_eq!(tx.fee, 100);
        let OperationBody::InvokeHostFunction(op) = &tx.operations[0].body else {
            panic!("not an invoke");
        };
        let HostFunction::InvokeContract(call) = &op.host_function else {
            panic!("not a contract call");
        };
        assert_eq!(call.function_name.0.to_utf8_string_lossy(), "execute");
        assert_eq!(call.args.len(), 1);
        assert_eq!(call.contract_address, contract_address([5u8; 32]));
    }

    fn transaction_data(resource_fee: i64) -> SorobanTransactionData {
        SorobanTransactionData {
            ext: SorobanTransactionDataExt::V0,
            resources: SorobanResources {
                footprint: LedgerFootprint {
                    read_only: VecM::default(),
                    read_write: VecM::default(),
                },
                instructions: 1_000,
                disk_read_bytes: 10,
                write_bytes: 20,
            },
            resource_fee,
        }
    }

    #[test]
    fn builds_a_restore_from_the_preamble() {
        let data = transaction_data(5_000);
        let tx = restore_footprint(&key(), 9, data.clone(), 5_000, 100).unwrap();
        assert_eq!(tx.seq_num, SequenceNumber(9));
        assert_eq!(tx.fee, 5_100);
        assert_eq!(tx.ext, TransactionExt::V1(data.clone()));
        assert!(matches!(
            tx.operations[0].body,
            OperationBody::RestoreFootprint(_)
        ));
        assert!(restore_footprint(&key(), 9, data, u64::MAX, 100).is_err());
    }

    #[test]
    fn assembling_adds_the_simulation_and_resource_fee() {
        let tx = invoke(&key(), 1, [5u8; 32], "execute", vec![], 100).unwrap();
        let data = SorobanTransactionData {
            ext: SorobanTransactionDataExt::V0,
            resources: SorobanResources {
                footprint: LedgerFootprint {
                    read_only: VecM::default(),
                    read_write: VecM::default(),
                },
                instructions: 1_000,
                disk_read_bytes: 10,
                write_bytes: 20,
            },
            resource_fee: 5_000,
        };
        let assembled = assemble(tx, data.clone(), vec![], 5_000).unwrap();
        assert_eq!(assembled.fee, 5_100);
        assert_eq!(assembled.ext, TransactionExt::V1(data));
    }

    #[test]
    fn signs_the_keepers_auth_entry_for_a_channel_source() {
        use stellar_xdr::{
            ScBytes, SorobanAddressCredentials, SorobanAuthorizedFunction,
            SorobanAuthorizedInvocation,
        };
        let keeper = key();
        let passphrase = crate::config::TESTNET_PASSPHRASE;
        let entry = SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: account_sc_address(&keeper),
                nonce: 42,
                signature_expiration_ledger: 0,
                signature: ScVal::Void,
            }),
            root_invocation: SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                    contract_address: contract_address([5u8; 32]),
                    function_name: ScSymbol("execute_batch".try_into().unwrap()),
                    args: VecM::default(),
                }),
                sub_invocations: VecM::default(),
            },
        };
        let signed = sign_auth_entry(entry, &keeper, passphrase, 1_100).unwrap();
        let SorobanCredentials::Address(credentials) = &signed.credentials else {
            panic!("address credentials");
        };
        assert_eq!(credentials.signature_expiration_ledger, 1_100);
        assert_eq!(credentials.nonce, 42);

        let ScVal::Vec(Some(items)) = &credentials.signature else {
            panic!("a signature vector");
        };
        let ScVal::Map(Some(fields)) = &items[0] else {
            panic!("a signature map");
        };
        let bytes = |i: usize| match &fields[i].val {
            ScVal::Bytes(ScBytes(b)) => b.to_vec(),
            other => panic!("bytes, got {other:?}"),
        };
        assert_eq!(bytes(0), keeper.verifying_key().to_bytes().to_vec());
        // The signature covers the expiry it was given, on this network only.
        let payload = auth_payload(&signed, passphrase).unwrap();
        let signature = ed25519_dalek::Signature::from_slice(&bytes(1)).unwrap();
        keeper.verifying_key().verify(&payload, &signature).unwrap();
        let elsewhere = auth_payload(&signed, crate::config::LOCAL_PASSPHRASE).unwrap();
        assert!(keeper
            .verifying_key()
            .verify(&elsewhere, &signature)
            .is_err());

        // Source-account entries are left alone.
        let source = SorobanAuthorizationEntry {
            credentials: SorobanCredentials::SourceAccount,
            ..signed.clone()
        };
        assert_eq!(
            sign_auth_entry(source.clone(), &keeper, passphrase, 9).unwrap(),
            source
        );
    }

    #[test]
    fn signature_verifies_against_the_network_hash() {
        let tx = invoke(&key(), 1, [5u8; 32], "execute", vec![], 100).unwrap();
        let passphrase = crate::config::TESTNET_PASSPHRASE;
        let TransactionEnvelope::Tx(env) = sign(tx.clone(), &key(), passphrase).unwrap() else {
            panic!("v1 envelope");
        };
        let unsigned = TransactionEnvelope::Tx(TransactionV1Envelope {
            tx,
            signatures: VecM::default(),
        });
        let hash = unsigned.hash(network_id(passphrase)).unwrap();
        let sig =
            ed25519_dalek::Signature::from_slice(env.signatures[0].signature.0.as_slice()).unwrap();
        key().verifying_key().verify(&hash, &sig).unwrap();
        // The same signature is wrong for another network.
        let other = unsigned
            .hash(network_id(crate::config::LOCAL_PASSPHRASE))
            .unwrap();
        assert!(key().verifying_key().verify(&other, &sig).is_err());
    }
}
