"""SoroCron registry client built on py-stellar-base."""

from dataclasses import dataclass
from enum import Enum
from typing import Any, Iterable

from stellar_sdk import Keypair, Network as StellarNetwork, SorobanServer, TransactionBuilder, scval
from stellar_sdk.contract import Contract

from .errors import SoroCronError, error_from_message
from .schedule import Schedule


class Network(Enum):
    TESTNET = ("Test SDF Network ; September 2015", "https://soroban-testnet.stellar.org")
    PUBLIC = ("Public Global Stellar Network ; September 2015", "https://mainnet.sorobanrpc.stellar.org")

    @property
    def passphrase(self) -> str:
        return self.value[0]


@dataclass
class SoroCron:
    rpc_url: str
    network: Network
    contract_id: str
    secret_key: str | None = None
    fee: int = 100
    timeout: int = 60

    def __post_init__(self):
        self.server = SorobanServer(self.rpc_url)
        self.keypair = Keypair.from_secret(self.secret_key) if self.secret_key else None

    @property
    def public_key(self) -> str:
        if not self.keypair:
            raise ValueError("a secret key is required for writes")
        return self.keypair.public_key

    def _account(self):
        return self.server.get_account(self.public_key)

    def _arg(self, value: Any):
        if isinstance(value, str):
            if value.startswith(("G", "C")):
                return scval.to_address(value)
            return scval.to_symbol(value)
        if isinstance(value, bool): return scval.to_bool(value)
        if isinstance(value, int): return scval.to_int128(value)
        return scval.to_void()

    def _call(self, method: str, args: Iterable[Any] = (), send: bool = False):
        contract = Contract(self.contract_id)
        operation = contract.call(method, *(self._arg(a) for a in args))
        if not self.keypair:
            raise ValueError("a secret key is required to simulate this call")
        tx = (TransactionBuilder(self._account(), self.network.passphrase, base_fee=self.fee)
              .append_operation(operation).set_timeout(self.timeout).build())
        try:
            simulated = self.server.simulate_transaction(tx)
            if not send:
                return simulated
            tx = self.server.prepare_transaction(tx)
            tx.sign(self.keypair)
            return self.server.send_transaction(tx)
        except Exception as exc:
            raise error_from_message(str(exc)) from exc

    def _read(self, method: str, args: Iterable[Any] = ()) -> Any:
        return self._call(method, args, send=False)

    def config(self): return self._read("config")
    def get_job(self, job_id: int): return self._read("get_job", [job_id])
    def get_jobs(self, start: int = 0, limit: int = 50): return self._read("get_jobs", [start, limit])
    def keeper_stats(self, keeper: str | None = None): return self._read("keeper_stats", [keeper or self.public_key])
    def is_due(self, job_id: int) -> bool: return bool(self._read("is_due", [job_id]))

    def create(self, target: str, function: str, args: list[Any], schedule: Schedule,
               fee_per_run: int, deposit: int, max_runs: int = 0):
        return self._call("create_job", [self.public_key, target, function, args, 0, schedule.as_scval(),
                                          0, fee_per_run, 0, max_runs, 0, None, None, None], send=True)

    def fund(self, job_id: int, amount: int): return self._call("fund_job", [self.public_key, job_id, amount], send=True)
    def update(self, job_id: int, **changes): return self._call("update_job", [job_id, changes], send=True)
    def cancel(self, job_id: int): return self._call("cancel_job", [job_id], send=True)
    def stake(self, amount: int): return self._call("stake", [self.public_key, amount], send=True)
