import { describe, expect, it } from "vitest";
import { decryptLogPayload, deriveGroupKey, encryptLogPayload } from "../crypto";
import type { PrintLogPayload } from "../../types";

describe("SpoolSplit Rust <-> Web Crypto Cross-Compatibility", () => {
  const GROUP_ID = "4198ca66-7b18-4f4e-909f-d7e49aa30759";
  const SPOOL_ID = "77777777-7777-4777-8777-777777777777";
  const SALT_B64 = "c3Bvb2xzcGxpdHNhbHQxNg==";
  const PASSPHRASE = "SpoolSplit-CrossCompat-2026!";

  // Generated directly by `cargo test rust_web_cross_compat_vector` in src-tauri/src/core/crypto.rs
  const RUST_NONCE_B64 = "ECEyQ1RldoeYqbrL";
  const RUST_CIPHERTEXT_B64 =
    "xNcKRNTYUI3aRM01T6TCJphZAlhsGYPML36J95NYsChUYgfYEAqwVgc/+hpwQQ3ZRgmpRKUPzoRSl5FnG0nC7ILEvnpJAObjidyZ6ohcuqMVE74RAs9Irs676wVWKWBEurRdPnEoMmlpKp4eTLvOGrmyaxkBBELeyy4yFL7H0WyWedYAXnSDVIyqDVhaN711lnFsaSGWwGRuKOoBrWakHsrWBbhqp/OI7hJXkbBlUqRNQ9bj5095dAkWq5HJAimESOz3/Bb4unepwpBcBcp3A0tqlqvQXLtbOfBIX66mrhYbfNUNGNpftiGuc1v+b0A=";

  it("decrypts a real ciphertext vector produced by Rust Argon2id + AES-256-GCM", async () => {
    const key = await deriveGroupKey(PASSPHRASE, SALT_B64);
    const decrypted = await decryptLogPayload<PrintLogPayload>(
      key,
      RUST_CIPHERTEXT_B64,
      RUST_NONCE_B64,
      GROUP_ID,
      SPOOL_ID,
    );

    expect(decrypted).toEqual({
      filename: "kobra3_staffa.gcode",
      total_layers: 120,
      stopped_at_layer: 48,
      expected_grams: 54.5,
      actual_grams: 21.25,
      saved_grams: 33.25,
      assignment: "self_user",
      stop_reason: "Annullata al layer 48",
      notes: "CrossCompat",
    });
  });

  it("rejects wrong passphrase and wrong AAD on Rust ciphertext", async () => {
    const wrongKey = await deriveGroupKey("passphrase-sbagliata", SALT_B64);
    await expect(
      decryptLogPayload(wrongKey, RUST_CIPHERTEXT_B64, RUST_NONCE_B64, GROUP_ID, SPOOL_ID),
    ).rejects.toThrow();

    const rightKey = await deriveGroupKey(PASSPHRASE, SALT_B64);
    await expect(
      decryptLogPayload(
        rightKey,
        RUST_CIPHERTEXT_B64,
        RUST_NONCE_B64,
        GROUP_ID,
        "99999999-9999-4999-8999-999999999999",
      ),
    ).rejects.toThrow();
  });

  it("performs Web encrypt -> decrypt roundtrip for manual phone adjustments", async () => {
    const key = await deriveGroupKey(PASSPHRASE, SALT_B64);
    const sample: PrintLogPayload = {
      filename: "Rettifica manuale",
      total_layers: 0,
      stopped_at_layer: null,
      slot_breakdown_grams: {},
      expected_grams: 12.5,
      actual_grams: 12.5,
      saved_grams: 0,
      assignment: "self_user",
      stop_reason: "Rettifica da smartphone",
      notes: "Scarto bobina",
    };

    const { ciphertextB64, nonceB64 } = await encryptLogPayload(key, sample, GROUP_ID, SPOOL_ID);
    const out = await decryptLogPayload(key, ciphertextB64, nonceB64, GROUP_ID, SPOOL_ID);
    expect(out).toEqual(sample);
  });
});
