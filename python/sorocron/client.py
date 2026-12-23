"""SoroCron registry client built on py-stellar-base."""

from enum import Enum
from typing import Any, Sequence

from stellar_sdk import Keypair, scval, xdr
from stellar_sdk.contract import ContractClient
from stellar_sdk.contract.exceptions import AssembledTransactionError

from .errors import error_from_message
from .schedule import Schedule


class Network(Enum):
    TESTNET = "Test SDF Network ; September 2015"
    PUBLIC = "Public Global Stellar Network ; September 2015"
    LOCAL = "Standalone Network ; February 2017"

    @property
    def passphrase(self) -> str:
        return self.value


def _optional(value: Any, encode) -> xdr.SCVal:
    return scval.to_void() if value is None else encode(value)


def _keepers(value: Sequence[str]) -> xdr.SCVal:
    return scval.to_vec([scval.to_address(k) for k in value])


def _decode(value: Any) -> Any:
    """Native value with addresses as strings."""
    if isinstance(value, dict):
        return {_decode(k): _decode(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_decode(v) for v in value]
    if type(value).__name__ == "Address":
        return value.address
    return value


def job_update_scval(
    function: str,
    args: Sequence[xdr.SCVal],
    schedule: Schedule,
    fee_per_run: int,
    max_fee_per_run: int = 0,
    max_runs: int = 0,
    end_at: int = 0,
    resolver: str | None = None,
    keepers: Sequence[str] | None = None,
    after: int | None = None,
    **extra: xdr.SCVal,
) -> xdr.SCVal:
    """The registry's `JobUpdate` struct; `JobParams` is the same plus `extra`."""
    return scval.to_struct(
        {
            "function": scval.to_symbol(function),
            "args": scval.to_vec(list(args)),
            "interval": scval.to_uint64(schedule.seconds),
            "schedule": schedule.to_scval(),
            "fee_per_run": scval.to_int128(fee_per_run),
            "max_fee_per_run": scval.to_int128(max_fee_per_run),
            "max_runs": scval.to_uint32(max_runs),
            "end_at": scval.to_uint64(end_at),
            "resolver": _optional(resolver, scval.to_address),
            "keepers": _optional(keepers, _keepers),
            "after": _optional(after, scval.to_uint64),
            **extra,
        }
    )


class SoroCron:
    """Reads need no key on testnet and mainnet. Writes are signed with `secret_key` and return once
    the transaction succeeds. All amounts are in stroops.

    Job arguments are `stellar_sdk.scval` values, for example
    `[scval.to_uint32(1), scval.to_address("G...")]`: the target's own types
    decide the encoding, so the client doesn't guess it.
    """

    def __init__(
        self,
        rpc_url: str,
        network: Network,
        contract_id: str,
        secret_key: str | None = None,
        base_fee: int = 100,
    ):
        self.contract_id = contract_id
        self.keypair = Keypair.from_secret(secret_key) if secret_key else None
        self.base_fee = base_fee
        self.client = ContractClient(contract_id, rpc_url, network.passphrase)

    @property
    def public_key(self) -> str:
        if not self.keypair:
            raise ValueError("a secret key is required for writes")
        return self.keypair.public_key

    def _invoke(self, method: str, args: Sequence[xdr.SCVal], send: bool) -> Any:
        # Without a key, reads are simulated from the SDK's null account. It exists
        # on testnet and mainnet but not on a fresh local network.
        options: dict[str, Any] = {"source": self.public_key} if self.keypair else {}
        if send:
            options = {"source": self.public_key, "signer": self.keypair}
        try:
            tx = self.client.invoke(
                method,
                list(args),
                parse_result_xdr_fn=lambda v: _decode(scval.to_native(v)),
                base_fee=self.base_fee,
                **options,
            )
            return tx.sign_and_submit() if send else tx.result()
        except AssembledTransactionError as exc:
            raise error_from_message(str(exc)) from exc

    def _read(self, method: str, *args: xdr.SCVal) -> Any:
        return self._invoke(method, args, send=False)

    def _write(self, method: str, *args: xdr.SCVal) -> Any:
        return self._invoke(method, args, send=True)

    # ------------------------------------------------------------- reads

    def version(self) -> int:
        return self._read("version")

    def config(self) -> dict[str, Any]:
        return self._read("config")

    def job_count(self) -> int:
        return self._read("job_count")

    def get_job(self, job_id: int) -> dict[str, Any] | None:
        """The job, or `None` when it doesn't exist (or was cancelled)."""
        return self._read("get_job", scval.to_uint64(job_id))

    def get_jobs(self, start: int = 0, limit: int = 50) -> list[dict[str, Any]]:
        return self._read("get_jobs", scval.to_uint64(start), scval.to_uint32(limit))

    def is_due(self, job_id: int) -> bool:
        return self._read("is_due", scval.to_uint64(job_id))

    def keeper_stats(self, keeper: str | None = None) -> dict[str, Any] | None:
        return self._read("keeper_stats", scval.to_address(keeper or self.public_key))

    # ------------------------------------------------------------ writes

    def create(
        self,
        target: str,
        function: str,
        args: Sequence[xdr.SCVal],
        schedule: Schedule,
        fee_per_run: int,
        deposit: int,
        start_at: int = 0,
        **options: Any,
    ) -> int:
        """Creates a job owned by this key and returns its id. `options` are
        `max_fee_per_run`, `max_runs`, `end_at`, `resolver`, `keepers`, `after`.
        """
        params = job_update_scval(
            function,
            args,
            schedule,
            fee_per_run,
            target=scval.to_address(target),
            start_at=scval.to_uint64(start_at),
            **options,
        )
        return self._write(
            "create_job", scval.to_address(self.public_key), params, scval.to_int128(deposit)
        )

    def fund(self, job_id: int, amount: int) -> int:
        """Adds to a job's balance and returns the new balance."""
        return self._write(
            "fund_job",
            scval.to_address(self.public_key),
            scval.to_uint64(job_id),
            scval.to_int128(amount),
        )

    def update(
        self,
        job_id: int,
        function: str,
        args: Sequence[xdr.SCVal],
        schedule: Schedule,
        fee_per_run: int,
        **options: Any,
    ) -> None:
        """Replaces every setting of a job; options left out are reset."""
        self._write(
            "update_job",
            scval.to_uint64(job_id),
            job_update_scval(function, args, schedule, fee_per_run, **options),
        )

    def cancel(self, job_id: int) -> int:
        """Deletes a job and returns the refund."""
        return self._write("cancel_job", scval.to_uint64(job_id))

    def stake(self, amount: int) -> Any:
        return self._write("stake", scval.to_address(self.public_key), scval.to_int128(amount))
