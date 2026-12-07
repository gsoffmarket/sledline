"use client";

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { getBase58Decoder } from "@solana/kit";
import { useEffect, useState } from "react";
import text from "./en.json";

const CHAIN = "solana:mainnet";
const CONNECT = "standard:connect";
const SIGN_AND_SEND = "solana:signAndSendTransaction";

type Step =
  | { kind: "choose" }
  | { kind: "busy"; message: string }
  | { kind: "error"; message: string }
  | { kind: "sent"; signature: string };

type ConnectFeature = { connect(): Promise<{ accounts: readonly WalletAccount[] }> };
type SignAndSendFeature = {
  signAndSendTransaction(...inputs: { account: WalletAccount; chain: string; transaction: Uint8Array }[]): Promise<{ signature: Uint8Array }[]>;
};

/** SignFix lets the trader sign the verified deposit in the same wallet that was crash-tested. */
export function SignFix({ authority, subaccount, amountUsd, amountLabel }: { authority: string; subaccount: number; amountUsd: number; amountLabel: string }) {
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [step, setStep] = useState<Step>({ kind: "choose" });

  useEffect(() => {
    const registry = getWallets();
    const usable = () => setWallets(registry.get().filter((wallet) => CONNECT in wallet.features && SIGN_AND_SEND in wallet.features && wallet.chains.includes(CHAIN)));
    usable();
    const offRegister = registry.on("register", usable);
    const offUnregister = registry.on("unregister", usable);
    return () => {
      offRegister();
      offUnregister();
    };
  }, []);

  const sign = async (wallet: Wallet) => {
    try {
      const { accounts } = await (wallet.features[CONNECT] as ConnectFeature).connect();
      const account = accounts.find((candidate) => candidate.address === authority);
      if (!account) {
        const connected = accounts[0]?.address ?? "none";
        setStep({ kind: "error", message: text.sign.wrongWallet.replace("{connected}", short(connected)).replace("{expected}", short(authority)) });
        return;
      }
      setStep({ kind: "busy", message: text.sign.building });
      const response = await fetch("/api/v1/fix", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: authority, subaccount, amountMicroUsdc: String(BigInt(amountUsd) * 1_000_000n) }),
      });
      if (!response.ok) {
        setStep({ kind: "error", message: text.sign.failed });
        return;
      }
      const built = (await response.json()) as { transaction: string; simulation: { ok: boolean } };
      if (!built.simulation.ok) {
        setStep({ kind: "error", message: text.sign.rejectedBySimulation.replace("{amount}", amountLabel) });
        return;
      }
      setStep({ kind: "busy", message: `${text.sign.simulated} ${text.sign.signing}` });
      const transaction = Uint8Array.from(atob(built.transaction), (char) => char.charCodeAt(0));
      const [result] = await (wallet.features[SIGN_AND_SEND] as SignAndSendFeature).signAndSendTransaction({ account, chain: CHAIN, transaction });
      setStep({ kind: "sent", signature: getBase58Decoder().decode(result.signature) });
    } catch {
      setStep({ kind: "error", message: text.sign.declined });
    }
  };

  if (step.kind === "sent") {
    return (
      <p role="status">
        {text.sign.sent}{" "}
        <a href={`https://solscan.io/tx/${step.signature}`} target="_blank" rel="noreferrer" className="mono">
          {short(step.signature)} <span aria-hidden="true">↗</span>
          <span className="visually-hidden"> ({text.footer.external})</span>
        </a>
      </p>
    );
  }
  return (
    <div className="sign">
      <p className="small">{text.sign.disclosure}</p>
      {wallets.length === 0 ? (
        <p className="small">{text.sign.noWallet}</p>
      ) : (
        <div className="sign-row">
          <span className="mono">{text.sign.choose}</span>
          {wallets.map((wallet) => (
            <button key={wallet.name} type="button" className="button" disabled={step.kind === "busy"} onClick={() => void sign(wallet)}>
              {/* Wallet icons are data URIs the wallet itself registered. */}
              <img src={wallet.icon} alt="" width={18} height={18} />
              {wallet.name}
            </button>
          ))}
        </div>
      )}
      {step.kind === "busy" && <p className="small" role="status">{step.message}</p>}
      {step.kind === "error" && <p className="small" role="alert">{step.message}</p>}
    </div>
  );
}

function short(value: string): string {
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
