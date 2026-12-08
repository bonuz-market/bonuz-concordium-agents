import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1";
import { evmAddressOf, short } from "../src/venue/checks.js";

describe("evmAddressOf", () => {
  it("derives the same address as viem from an uncompressed CIS-8 key", () => {
    const pk = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
    const pub = Buffer.from(secp256k1.getPublicKey(pk.slice(2), false)).toString("hex");
    expect(pub.startsWith("04")).toBe(true);
    expect(evmAddressOf(pub)).toBe(privateKeyToAccount(pk).address.toLowerCase());
    expect(evmAddressOf(`0x${pub}`)).toBe(privateKeyToAccount(pk).address.toLowerCase());
  });
});

describe("short", () => {
  it("keeps short strings and trims long ones", () => {
    expect(short("abc")).toBe("abc");
    expect(short("3RyeDuTfhG4pzh8Zuj4sR6dZpzStLrDaRM5yBs5odrNQymwA9k")).toBe("3RyeDu…wA9k");
  });
});
