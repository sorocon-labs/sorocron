/**
 * Known SoroCron deployments. Mirrors deployments/<network>.json in the
 * repository; update both together when redeploying (Stellar resets
 * testnet periodically).
 */
import { Networks } from "@stellar/stellar-sdk";

/** RPC, passphrase, explorer and Friendbot for a network, without contracts. */
export interface NetworkDefaults {
  name: "testnet" | "mainnet" | "local";
  /** Empty where there is no public default (mainnet): bring your own provider. */
  rpcUrl: string;
  networkPassphrase: string;
  /** Empty where there is no public explorer (a local network). */
  explorer: string;
  /** Funds new accounts; empty on mainnet. */
  friendbot: string;
}

export interface NetworkConfig extends Omit<NetworkDefaults, "friendbot"> {
  friendbot?: string;
  contracts: {
    registry: string;
    executor: string;
    ttlGuardian: string;
    feeToken: string;
    counter?: string;
    flagResolver?: string;
  };
}

/** Mirrors deployments/testnet.json; scripts/sync-deployment.mjs updates it on redeploy. */
export const TESTNET: NetworkConfig & NetworkDefaults = {
  name: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  explorer: "https://stellar.expert/explorer/testnet",
  friendbot: "https://friendbot.stellar.org",
  contracts: {
    registry: "CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4",
    executor: "CA7YGKMX4OZYNRMQWTLYZSG2WC52OWOCSV4XIQ75SX5LIRISTQIWMLCV",
    ttlGuardian: "CB7GKJSFY7PIESJW7JEPH4HHOAJ5XOCESWJPPWDGZ4REEQ2Y72YCDFGP",
    feeToken: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    counter: "CBYUUVNSCHQ7Q4X5XCPOP76UBDEXA6LO54F27LLXAZH5VMNXIN73MB7W",
    flagResolver: "CDYKTISS6TCWDPE2NJ5YVD3FJU6ULCZXLMSQE32XQTIICMCVDDIGHWXO",
  },
};

/**
 * Mainnet defaults. SoroCron has no mainnet deployment yet, so there are no
 * contracts, and no public RPC default: set your provider's URL.
 */
export const MAINNET: NetworkDefaults = {
  name: "mainnet",
  rpcUrl: "",
  networkPassphrase: Networks.PUBLIC,
  explorer: "https://stellar.expert/explorer/public",
  friendbot: "",
};

/** A local network: `docker run -p 8000:8000 stellar/quickstart --local`. */
export const LOCAL: NetworkDefaults = {
  name: "local",
  rpcUrl: "http://localhost:8000/rpc",
  networkPassphrase: Networks.STANDALONE,
  explorer: "",
  friendbot: "http://localhost:8000/friendbot",
};
