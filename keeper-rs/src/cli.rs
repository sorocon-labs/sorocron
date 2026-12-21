//! Command-line flags (#319). There are only three, so they're parsed by hand:
//! anything else is refused before any RPC call or signing, so a typo such as
//! `--dryrun` can't start a live keeper.

/// What the command line asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    /// Run the keeper.
    Run { dry_run: bool, once: bool },
    /// Print usage and exit 0.
    Help,
}

/// Parses the arguments after the program name. `--help`/`-h` wins over
/// everything else; any other argument than `--dry-run` and `--once` is an
/// error naming it.
pub fn parse_args<S: AsRef<str>>(args: &[S]) -> Result<Command, String> {
    let (mut dry_run, mut once) = (false, false);
    let mut unknown = Vec::new();
    for arg in args.iter().map(AsRef::as_ref) {
        match arg {
            "--help" | "-h" => return Ok(Command::Help),
            "--dry-run" => dry_run = true,
            "--once" => once = true,
            other => unknown.push(other.to_owned()),
        }
    }
    match unknown.as_slice() {
        [] => Ok(Command::Run { dry_run, once }),
        [one] => Err(format!(
            "unknown argument `{one}` (expected --dry-run, --once or --help)"
        )),
        many => Err(format!(
            "unknown arguments {} (expected --dry-run, --once or --help)",
            many.iter()
                .map(|a| format!("`{a}`"))
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

/// Environment variables the keeper reads, with their defaults.
pub const ENV_VARS: &[(&str, &str, &str)] = &[
    ("STELLAR_NETWORK", "testnet", "testnet, mainnet or local"),
    (
        "STELLAR_RPC_URL",
        "network default",
        "RPC endpoint (required on mainnet)",
    ),
    (
        "STELLAR_RPC_URLS",
        "",
        "several endpoints, most preferred first; replaces STELLAR_RPC_URL",
    ),
    (
        "SOROCRON_CONTRACT_ID",
        "deployments/<network>.json",
        "registry contract (C...)",
    ),
    (
        "STELLAR_SECRET_KEY",
        "",
        "the staked keeper's secret key; required except with --dry-run",
    ),
    (
        "CHANNEL_SECRET_KEYS",
        "",
        "comma-separated channel accounts that pay network fees",
    ),
    (
        "POLL_INTERVAL_MS",
        "10000",
        "milliseconds between ticks, at least 1000",
    ),
    ("BATCH_SIZE", "10", "jobs per execute_batch (1 to 20)"),
    (
        "MIN_PROFIT_STROOPS",
        "0",
        "skip batches whose XLM fees don't beat the network cost by this",
    ),
    (
        "MAX_COST_PER_JOB_STROOPS",
        "10000000",
        "with non-XLM fees, the most network cost per job; 0 sends any batch",
    ),
    ("INCLUSION_FEE", "off", "fixed inclusion fee bid in stroops"),
    (
        "FEE_PERCENTILE",
        "p70",
        "percentile of recent Soroban fees to bid",
    ),
    (
        "MAX_INCLUSION_FEE",
        "100000",
        "highest inclusion fee bid, in stroops",
    ),
    (
        "MAX_RESTORE_FEE_STROOPS",
        "0",
        "restore archived state when it costs at most this; 0 never",
    ),
    (
        "TOPUP_STAKE_TO_XLM",
        "0",
        "stake up to this whenever the keeper holds less; 0 off",
    ),
    (
        "METRICS_PORT",
        "0",
        "serve /metrics and /healthz on this port; 0 off",
    ),
    (
        "LOG_FORMAT",
        "text",
        "text, or json for one object per line",
    ),
    (
        "MIN_BALANCE_XLM",
        "5",
        "warn when the keeper or a channel holds less",
    ),
    ("ALERT_WEBHOOK_URL", "", "post alerts to this webhook"),
    ("ALERT_FORMAT", "generic", "discord, slack or generic"),
    (
        "ALERT_COOLDOWN_MS",
        "3600000",
        "each alert repeats at most once per this",
    ),
];

/// The `--help` text: flags, then every environment variable and its default.
pub fn usage() -> String {
    let mut out = String::from(
        "sorocron-keeper: runs due SoroCron jobs and earns their fees.\n\n\
         USAGE:\n    sorocron-keeper [--dry-run] [--once]\n\n\
         FLAGS:\n    \
         --dry-run    simulate every batch but never send (no secret key needed)\n    \
         --once       run one pass and exit (non-zero if it failed)\n    \
         -h, --help   print this help\n\n\
         ENVIRONMENT (default in brackets; see docs/configuration.md):\n",
    );
    let width = ENV_VARS
        .iter()
        .map(|(name, _, _)| name.len())
        .max()
        .unwrap_or(0);
    for (name, default, what) in ENV_VARS {
        let default = if default.is_empty() {
            String::new()
        } else {
            format!(" [{default}]")
        };
        out.push_str(&format!("    {name:<width$}  {what}{default}\n"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_flags_runs_live() {
        assert_eq!(
            parse_args::<&str>(&[]),
            Ok(Command::Run {
                dry_run: false,
                once: false
            })
        );
    }

    #[test]
    fn known_flags_in_any_order() {
        assert_eq!(
            parse_args(&["--once", "--dry-run"]),
            Ok(Command::Run {
                dry_run: true,
                once: true
            })
        );
        assert_eq!(
            parse_args(&["--dry-run"]),
            Ok(Command::Run {
                dry_run: true,
                once: false
            })
        );
    }

    #[test]
    fn help_wins() {
        assert_eq!(parse_args(&["--help"]), Ok(Command::Help));
        assert_eq!(parse_args(&["-h"]), Ok(Command::Help));
        assert_eq!(parse_args(&["--dryrun", "--help"]), Ok(Command::Help));
    }

    #[test]
    fn misspelled_dry_run_is_refused_by_name() {
        for typo in ["--dryrun", "--dry_run", "-dry-run", "dry-run", "--DRY-RUN"] {
            let err = parse_args(&[typo]).unwrap_err();
            assert!(err.contains(&format!("`{typo}`")), "{err}");
        }
    }

    #[test]
    fn several_unknown_arguments_are_all_named() {
        let err = parse_args(&["--once", "--fast", "extra"]).unwrap_err();
        assert!(err.contains("`--fast`, `extra`"), "{err}");
    }

    #[test]
    fn usage_lists_flags_and_every_variable() {
        let text = usage();
        for flag in ["--dry-run", "--once", "--help"] {
            assert!(text.contains(flag), "missing {flag}");
        }
        for (name, default, _) in ENV_VARS {
            assert!(text.contains(name), "missing {name}");
            if !default.is_empty() {
                assert!(
                    text.contains(&format!("[{default}]")),
                    "missing default of {name}"
                );
            }
        }
    }
}
