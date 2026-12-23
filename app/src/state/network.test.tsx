import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { LOCAL, TESTNET } from "@sorocron/sdk";
import { Asset } from "@stellar/stellar-sdk";
import { NetworkProvider, explorerUrl, parseNetwork, searchFor, useNetwork, walletMismatch } from "./network";
import { RegistryProvider, useRegistry } from "./registry";
import { useAllJobs } from "./jobs";

const connect = vi.hoisted(() => vi.fn());
vi.mock("@sorocron/sdk", async (original) => ({
  ...(await original<typeof import("@sorocron/sdk")>()),
  SoroCron: { connect },
}));

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  StellarWalletsKit: {
    init: vi.fn(),
    getNetwork: vi.fn().mockResolvedValue({ networkPassphrase: "" }),
    signTransaction: vi.fn(),
    setWallet: vi.fn(),
    getAddress: vi.fn().mockResolvedValue({ address: "" }),
    fetchAddress: vi.fn().mockResolvedValue({ address: "" }),
    disconnect: vi.fn(),
    authModal: vi.fn(),
    selectedModule: {},
  },
  Networks: { TESTNET: "TESTNET", STANDALONE: "STANDALONE" },
}));

vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({
  defaultModules: () => [],
}));

const OTHER_REGISTRY = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const DEPLOYMENT = {
  registry: "CBYUUVNSCHQ7Q4X5XCPOP76UBDEXA6LO54F27LLXAZH5VMNXIN73MB7W",
  executor: "CA7YGKMX4OZYNRMQWTLYZSG2WC52OWOCSV4XIQ75SX5LIRISTQIWMLCV",
  ttlGuardian: "CB7GKJSFY7PIESJW7JEPH4HHOAJ5XOCESWJPPWDGZ4REEQ2Y72YCDFGP",
};

describe("parseNetwork (#225)", () => {
  it("is testnet unless the address asks for local", () => {
    for (const search of ["", "?network=testnet", "?network=Testnet", "?theme=dark"]) {
      const { network, problem } = parseNetwork(search, DEPLOYMENT);
      expect(network.name, search).toBe("testnet");
      expect(network.networkPassphrase).toBe(TESTNET.networkPassphrase);
      expect(network.contracts).toEqual(TESTNET.contracts);
      expect(problem).toBeUndefined();
    }
  });

  it("reads a local network's contracts from its deployment", () => {
    const { network, problem } = parseNetwork("?network=local", DEPLOYMENT);
    expect(network).toMatchObject({
      name: "local",
      label: "Local",
      rpcUrl: LOCAL.rpcUrl,
      networkPassphrase: LOCAL.networkPassphrase,
      explorer: "",
      contracts: { ...DEPLOYMENT, feeToken: Asset.native().contractId(LOCAL.networkPassphrase) },
    });
    expect(problem).toBeUndefined();
    expect(parseNetwork("?network=LOCAL", DEPLOYMENT).network.name).toBe("local");
  });

  it("explains a local network with no deployment", () => {
    const { network, problem } = parseNetwork("?network=local", undefined);
    expect(network.name).toBe("local");
    expect(network.contracts.registry).toBe("");
    expect(problem).toMatch(/no SoroCron deployment on this local network.*STELLAR_NETWORK=local npm run deploy/);
  });

  it("points at another registry and RPC", () => {
    const { network, problem } = parseNetwork(`?network=local&registry=${OTHER_REGISTRY}&rpc=http://127.0.0.1:8001/rpc`, undefined);
    expect(network.contracts.registry).toBe(OTHER_REGISTRY);
    expect(network.rpcUrl).toBe("http://127.0.0.1:8001/rpc");
    expect(problem).toBeUndefined();
    expect(parseNetwork(`?registry=${OTHER_REGISTRY}`).network.contracts.registry).toBe(OTHER_REGISTRY);
  });

  it("falls back, and says so, on what it can't use", () => {
    const mainnet = parseNetwork("?network=mainnet", DEPLOYMENT);
    expect(mainnet.network.name).toBe("testnet");
    expect(mainnet.problem).toMatch(/not "mainnet", so it's showing testnet/);

    const bad = parseNetwork("?registry=GABC&rpc=ftp://example.com", DEPLOYMENT);
    expect(bad.network.contracts.registry).toBe(TESTNET.contracts.registry);
    expect(bad.network.rpcUrl).toBe(TESTNET.rpcUrl);
    expect(bad.problem).toMatch(/"GABC" isn't a contract address/);
    expect(bad.problem).toMatch(/"ftp:\/\/example.com" isn't an http or https address/);
  });

  it("switches by query string, dropping the old network's overrides", () => {
    expect(searchFor("", "local")).toBe("?network=local");
    expect(searchFor(`?network=local&registry=${OTHER_REGISTRY}&rpc=http://x&theme=dark`, "testnet")).toBe("?theme=dark");
    expect(searchFor("?network=local", "testnet")).toBe("");
  });

  it("links to an explorer only where there is one", () => {
    expect(explorerUrl(TESTNET, "tx", "abc")).toBe(`${TESTNET.explorer}/tx/abc`);
    expect(explorerUrl(parseNetwork("?network=local", DEPLOYMENT).network, "tx", "abc")).toBeUndefined();
  });

  it("warns about Freighter with the chosen network's passphrase", () => {
    const testnet = parseNetwork("", DEPLOYMENT).network;
    const local = parseNetwork("?network=local", DEPLOYMENT).network;
    const onTestnet = { network: "TESTNET", networkPassphrase: TESTNET.networkPassphrase };
    expect(walletMismatch(onTestnet, testnet)).toBeUndefined();
    expect(walletMismatch(onTestnet, local)).toBe(
      `Freighter is set to TESTNET. Add a custom network in Freighter with the passphrase "${LOCAL.networkPassphrase}" and RPC ${LOCAL.rpcUrl}, switch to it, and try again.`,
    );
    expect(walletMismatch({ network: "PUBLIC", networkPassphrase: "Public Global Stellar Network ; September 2015" }, testnet)).toBe(
      "Freighter is set to PUBLIC. Switch it to Testnet and try again.",
    );
    // Freighter couldn't say: don't block on it.
    expect(walletMismatch({ networkPassphrase: "", error: { message: "locked" } }, local)).toBeUndefined();
  });
});

describe("switching networks (#225)", () => {
  function client(jobs: string[], maxBatch = 20) {
    return {
      contractId: "",
      config: vi.fn(async () => ({})),
      allJobs: vi.fn(async () => jobs.map((fn, i) => ({ id: BigInt(i), function: fn }))),
      version: vi.fn(async () => 4),
      limits: vi.fn(async () => ({ max_batch: maxBatch })),
    };
  }

  function Probe() {
    // The full job list loads only while a page asks for it (#335).
    const { jobs, loading } = useAllJobs();
    const { network, switchTo } = useNetwork();
    return (
      <>
        <p>
          {network.name}: {loading ? "loading" : jobs.map((j) => j.function).join(",") || "none"}
        </p>
        <button type="button" onClick={() => switchTo("local")}>
          local
        </button>
      </>
    );
  }

  beforeEach(() => {
    window.history.replaceState(null, "", "/#/jobs");
    connect.mockReset();
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
  });

  it("reloads the registry's data from the new network", async () => {
    let resolveLocal!: (c: unknown) => void;
    connect.mockResolvedValueOnce(client(["testnetJob"])).mockReturnValueOnce(new Promise((r) => (resolveLocal = r)));

    render(
      <NetworkProvider>
        <RegistryProvider>
          <Probe />
        </RegistryProvider>
      </NetworkProvider>,
    );
    expect(await screen.findByText("testnet: testnetJob")).toBeTruthy();
    expect(connect.mock.calls[0][0].network.networkPassphrase).toBe(TESTNET.networkPassphrase);

    // Back/forward or a link: the address changes and the dashboard follows.
    await act(async () => {
      window.history.pushState(null, "", `/?network=local&registry=${OTHER_REGISTRY}#/jobs`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    // Testnet's jobs are gone before the local registry answers.
    expect(screen.getByText("local: loading")).toBeTruthy();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[1][0].network).toMatchObject({
      name: "local",
      networkPassphrase: LOCAL.networkPassphrase,
      contracts: { registry: OTHER_REGISTRY },
    });

    await act(async () => resolveLocal(client(["localJob"])));
    expect(await screen.findByText("local: localJob")).toBeTruthy();
    expect(window.location.hash).toBe("#/jobs");
  });

  it("switches from the selector, keeping the page", async () => {
    connect.mockResolvedValueOnce(client(["testnetJob"])).mockResolvedValueOnce(client(["localJob"]));
    render(
      <NetworkProvider localDeployment={DEPLOYMENT}>
        <RegistryProvider>
          <Probe />
        </RegistryProvider>
      </NetworkProvider>,
    );
    expect(await screen.findByText("testnet: testnetJob")).toBeTruthy();

    await act(async () => screen.getByRole("button", { name: "local" }).click());
    expect(window.location.search).toBe("?network=local");
    expect(window.location.hash).toBe("#/jobs");
    expect(await screen.findByText("local: localJob")).toBeTruthy();
    expect(connect.mock.calls[1][0].network.contracts.registry).toBe(DEPLOYMENT.registry);
  });

  it("reads the new registry's limits() (#386)", async () => {
    connect.mockResolvedValueOnce(client([], 20)).mockResolvedValueOnce(client([], 7));
    function Cap() {
      const { limits } = useRegistry();
      return <p>cap: {limits?.max_batch ?? "none"}</p>;
    }
    render(
      <NetworkProvider localDeployment={DEPLOYMENT}>
        <RegistryProvider>
          <Probe />
          <Cap />
        </RegistryProvider>
      </NetworkProvider>,
    );
    expect(await screen.findByText("cap: 20")).toBeTruthy();
    await act(async () => screen.getByRole("button", { name: "local" }).click());
    expect(await screen.findByText("cap: 7")).toBeTruthy();
  });

  it("connects to nothing on a local network without a deployment", async () => {
    connect.mockResolvedValue(client(["testnetJob"]));
    render(
      <NetworkProvider localDeployment={null}>
        <RegistryProvider>
          <Probe />
        </RegistryProvider>
      </NetworkProvider>,
    );
    expect(await screen.findByText("testnet: testnetJob")).toBeTruthy();
    await act(async () => screen.getByRole("button", { name: "local" }).click());
    expect(screen.getByText("local: none")).toBeTruthy();
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
