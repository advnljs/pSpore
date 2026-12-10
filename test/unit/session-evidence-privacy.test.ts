import assert from "node:assert/strict";
import { test } from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { filterMemoryText, MEMORY_REDACTION } from "../../src/memory/memory-privacy.js";
import { SessionEvidence } from "../../src/sessions/session-evidence.js";

function fromUserMessage(content: string): SessionEvidence {
  const manager = SessionManager.inMemory();
  manager.appendMessage({ role: "user", content, timestamp: 1 });
  return new SessionEvidence(manager, "privacy-fixture");
}

test("session evidence retains independent facts across paragraphs, lines, and explicitly delimited inline values", () => {
  const before = "The user's spectrometer uses violet glass.";
  const after = "The service gate opens on Tuesday.";
  const cases = [
    `${before}\n\nPassword: fixtureprivate\n\n${after}`,
    `${before}\nPassword: fixtureprivate\n${after}`,
    `${before} Password: "fixtureprivate generated phrase. Still part of the password.". ${after}`,
    `${before} Password: "fixtureprivate \\". Hidden inside the value.". ${after}`,
    `${before} 'Credentials' = "fixtureprivate". ${after}`,
    `${before} “Credential” ＝ “fixtureprivate”。${after}`,
    `${before}\r\ncredential:\r\n  fixtureprivate\r\n${after}`,
  ];
  for (const message of cases) {
    const evidence = fromUserMessage(message);
    assert.equal(evidence.recall({ query: "spectrometer" }).status, "matched");
    assert.equal(evidence.recall({ query: "Tuesday" }).status, "matched");
    assert.deepEqual(evidence.recall({ query: "fixtureprivate" }), { status: "no_match" });
    const directory = evidence.recall({});
    assert.ok(directory.status === "directory" && directory.sources[0]);
    assert.equal(directory.total, 1);
    assert.deepEqual(directory.sources[0].text.trim().split(/\n+/u), [before, after]);
    const opened = evidence.recall({ ref: directory.sources[0].ref });
    assert.ok(opened.status === "source");
    assert.deepEqual(opened.source.text.trim().split(/\n+/u), [before, after]);
    assert.doesNotMatch(JSON.stringify([directory, opened]), /fixtureprivate|generated phrase|Hidden inside/);
  }
  const inline = cases[2]!;
  assert.equal(filterMemoryText(inline), "");
  assert.equal(filterMemoryText(inline, { preserveLineNumbers: true }), MEMORY_REDACTION);
  const chinese = fromUserMessage('仪器使用紫色玻璃。密码："fixtureprivate"。侧门星期二开启。');
  assert.equal(chinese.recall({ query: "紫色玻璃" }).status, "matched");
  assert.equal(chinese.recall({ query: "星期二" }).status, "matched");
  assert.deepEqual(chinese.recall({ query: "fixtureprivate" }), { status: "no_match" });

  const bareSignature = fromUserMessage(`${before} sk-${"f".repeat(22)}. ${after}`);
  assert.equal(bareSignature.recall({ query: "spectrometer" }).status, "matched");
  assert.deepEqual(bareSignature.recall({ query: "Tuesday" }), { status: "no_match" });
  assert.equal(fromUserMessage("The credential review is scheduled for Friday.").recall({ query: "Friday" }).status, "matched");
});

test("evidence fails closed for ambiguous continuations, open literals, and multiline secret blocks", () => {
  const before = "The spectrometer uses violet glass.";
  const cases = [
    `${before} Password: fixtureprivate. uncertainfragment remains here.`,
    `${before} Cookie: "fixtureprivate"; uncertainfragment remains here.`,
    `${before} Password: "fixtureprivate.\nuncertainfragment remains here.\nclosing quote".`,
    `${before}\nToken: |\n  fixtureprivate. uncertainfragment remains here.\n  second private line.`,
    `${before}\nPassword: \`\`\`\nfixtureprivate. uncertainfragment remains here.\n\`\`\``,
    `${before}\n-----BEGIN PRIVATE KEY-----\nfixtureprivate. uncertainfragment remains here.\n-----END PRIVATE KEY-----`,
    `An earlier literal reads "fixtureprivate. uncertainfragment. Password: 'secondvalue'. trailing sentence."`,
    `My password is 'fixtureprivate uncertainfragment'. Token: "secondvalue".`,
    `The spectrometer uses violet glass; Password: fixtureprivate; uncertainfragment remains here.`,
  ];
  for (const message of cases) {
    const evidence = fromUserMessage(message);
    assert.deepEqual(evidence.recall({ query: "fixtureprivate uncertainfragment secondvalue" }), { status: "no_match" });
    const directory = evidence.recall({});
    assert.ok(directory.status === "directory");
    assert.doesNotMatch(JSON.stringify(directory), /fixtureprivate|uncertainfragment|secondvalue/);
    for (const source of directory.sources) {
      const opened = evidence.recall({ ref: source.ref });
      assert.ok(opened.status === "source");
      assert.equal(opened.source.text, before);
    }
  }
});
