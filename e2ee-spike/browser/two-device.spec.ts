import { expect, test } from "@playwright/test";

test("two isolated browser devices exchange encrypted messages and restore ratchets after reload", async ({ browser }) => {
  const aliceContext = await browser.newContext();
  const bobContext = await browser.newContext();
  const alicePage = await aliceContext.newPage();
  const bobPage = await bobContext.newPage();

  try {
    await Promise.all([alicePage.goto("/"), bobPage.goto("/")]);
    await alicePage.waitForFunction(() => !!(window as any).sallamE2eeHarness);
    await bobPage.waitForFunction(() => !!(window as any).sallamE2eeHarness);

    const aliceId = "sallam-browser-alice";
    const bobId = "sallam-browser-bob";

    await alicePage.evaluate((userId) => (window as any).sallamE2eeHarness.start(userId), aliceId);
    await bobPage.evaluate((userId) => (window as any).sallamE2eeHarness.start(userId), bobId);

    const bobBundle = await bobPage.evaluate(() => (window as any).sallamE2eeHarness.exportPublicBundle());
    await alicePage.evaluate(
      ({ peerId, bundle }) => (window as any).sallamE2eeHarness.establish(peerId, 1, bundle),
      { peerId: bobId, bundle: bobBundle },
    );

    const firstCiphertext = await alicePage.evaluate(
      ({ peerId, text }) => (window as any).sallamE2eeHarness.encrypt(peerId, 1, text),
      { peerId: bobId, text: "message before both browser restarts" },
    );
    expect(firstCiphertext).not.toContain("message before both browser restarts");
    const firstPlaintext = await bobPage.evaluate(
      ({ senderId, ciphertext }) => (window as any).sallamE2eeHarness.decrypt(senderId, 1, ciphertext),
      { senderId: aliceId, ciphertext: firstCiphertext },
    );
    expect(firstPlaintext).toBe("message before both browser restarts");

    // Reload Alice in the same browser context: her IndexedDB-backed sender ratchet must resume.
    await alicePage.evaluate(() => (window as any).sallamE2eeHarness.stop());
    await alicePage.reload();
    await alicePage.evaluate((userId) => (window as any).sallamE2eeHarness.start(userId), aliceId);

    const secondCiphertext = await alicePage.evaluate(
      ({ peerId, text }) => (window as any).sallamE2eeHarness.encrypt(peerId, 1, text),
      { peerId: bobId, text: "message after sender browser restart" },
    );
    expect(secondCiphertext).not.toContain("message after sender browser restart");
    const secondPlaintext = await bobPage.evaluate(
      ({ senderId, ciphertext }) => (window as any).sallamE2eeHarness.decrypt(senderId, 1, ciphertext),
      { senderId: aliceId, ciphertext: secondCiphertext },
    );
    expect(secondPlaintext).toBe("message after sender browser restart");

    // Reload Bob as well: his persisted receiver ratchet must decrypt the next envelope.
    await bobPage.evaluate(() => (window as any).sallamE2eeHarness.stop());
    await bobPage.reload();
    await bobPage.evaluate((userId) => (window as any).sallamE2eeHarness.start(userId), bobId);

    const thirdCiphertext = await alicePage.evaluate(
      ({ peerId, text }) => (window as any).sallamE2eeHarness.encrypt(peerId, 1, text),
      { peerId: bobId, text: "message after recipient browser restart" },
    );
    expect(thirdCiphertext).not.toContain("message after recipient browser restart");
    const thirdPlaintext = await bobPage.evaluate(
      ({ senderId, ciphertext }) => (window as any).sallamE2eeHarness.decrypt(senderId, 1, ciphertext),
      { senderId: aliceId, ciphertext: thirdCiphertext },
    );
    expect(thirdPlaintext).toBe("message after recipient browser restart");
  } finally {
    await aliceContext.close();
    await bobContext.close();
  }
});
