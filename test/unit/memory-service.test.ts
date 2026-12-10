import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { PinnedContextLoader } from "../../src/memory/context-loader.js";
import { filterMemoryText, MEMORY_REDACTION, splitMemoryLines } from "../../src/memory/memory-privacy.js";
import { MemoryService } from "../../src/memory/memory-service.js";
import { createMemoryTools } from "../../src/memory/memory-tools.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true }))));

describe("memory service", () => {
  test("locates independent patch-source failures and keeps the authorized batch atomic", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const header = "# Handwritten checklist\n";
    const old = ["Use linen tabs for inspection.", "Label cartons in gray and choose short cords."];
    const current = ["Use cotton tabs for inspection.", "Label cartons in black and choose long cords."];
    const supplement = "For wide crates use a separate crossbar.";
    await writeFile(path, header);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(header), old.map((fact) => ({ fact, sources: ["session:old"] })));
    const initial = await readFile(path, "utf8");
    const [firstId, secondId] = [...initial.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    const tool = createMemoryTools("main", memory, () => ({ recording: "main@repair", text: `${current.join(" ")} ${supplement}` }))
      .find(({ name }) => name === "memory_curate");
    assert.ok(firstId && secondId && tool);
    const send = (after: string, extra: string, sha = digest(initial)) => tool.execute("batch-repair", {
      expectedSha256: sha,
      entries: [
        { operation: "patch", entryId: firstId, edits: [{ before: "linen", after: "cotton" }] },
        { operation: "patch", entryId: secondId, edits: [{ before: "gray", after }, { before: "short", after: "long" }], supplement: extra },
      ],
    }, undefined, undefined, {} as never);

    await assert.rejects(send("yellow", "a separate crossbar"), (error: Error) => {
      assert.match(error.message, /Nothing was saved for this batch/);
      assert.match(error.message, /entries\[1\]\.edits\[0\]\.after Patch after value unverified\. No exact match/);
      assert.match(error.message, /entries\[1\]\.supplement A supplement must be a complete statement/);
      assert.doesNotMatch(error.message, /entries\[0\]|edits\[1\]|yellow|crossbar/);
      return true;
    });
    await assert.rejects(send("yellow", "a separate crossbar", "0".repeat(64)), (error: Error) => {
      assert.match(error.message, /Memory conflict/);
      assert.doesNotMatch(error.message, /entries\[|Nothing was saved/);
      return true;
    });
    assert.equal(await readFile(path, "utf8"), initial);
    const saved = await send("black", supplement);
    assert.equal((saved.details as { replaced: number }).replaced, 2);
    const updated = await readFile(path, "utf8");
    assert.ok(current.every((fact) => updated.includes(fact)) && updated.includes(supplement));
  });

  test("explains rejected after values without confirming hidden matches or changing atomic writes", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const header = "# Keep the editor's note.\n";
    const saved = "Use maple trays, pine signs, oak tags, brass hooks and short screws.";
    const single = "Catalog covers use linen stock.";
    await writeFile(path, header);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(header), [saved, single].map((fact) => ({ fact, sources: ["session:older"] })));
    const initial = await readFile(path, "utf8");
    const [firstId, secondId] = [...initial.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]!);
    let text = "Use quartzite trays. Seal the archive; angle the labels. A manual says ‘sherbet plate’.\n\n"
      + "```\nexample stamp\n```\n\nCatalog covers use slatetone stock.";
    const curate = createMemoryTools("main", memory, () => ({ recording: "main@literal", text }))
      .find(({ name }) => name === "memory_curate")!;
    const call = (entries: unknown[]) => curate.execute("fragment-diagnostics", {
      expectedSha256: digest(initial), entries,
    }, undefined, undefined, {} as never);
    const patch = (edits: { before: string; after: string }[]) => ({ operation: "patch", entryId: firstId, edits });
    const full = { operation: "patch", entryId: secondId, edits: [{ before: single, after: "Catalog covers use slate stock." }] };
    const failed = [patch([
      { before: "maple", after: "quartz" }, { before: "pine", after: "archive; angle" },
      { before: "oak", after: "sherbet plate" }, { before: "brass", after: "example stamp" },
      { before: "short", after: "medium" },
    ]), full];
    await assert.rejects(call(failed), (error: Error) => {
      assert.match(error.message, /Nothing was saved for this batch/);
      assert.match(error.message, /entries\[0\]\.edits\[0\]\.after .*cuts a word or token boundary/);
      assert.match(error.message, /entries\[0\]\.edits\[1\]\.after .*crosses a sentence or clause boundary/);
      assert.match(error.message, /entries\[0\]\.edits\[2\]\.after .*outside eligible user prose/);
      assert.match(error.message, /entries\[0\]\.edits\[3\]\.after .*outside eligible user prose/);
      assert.match(error.message, /entries\[0\]\.edits\[4\]\.after .*No exact match/);
      assert.match(error.message, /entries\[1\]\.edits\[0\]\.after .*value extracted from the whole-entry patch.*cuts a word or token boundary/);
      assert.doesNotMatch(error.message, /quartz|archive; angle|sherbet|example stamp|medium|slatetone/);
      return true;
    });
    assert.equal(await readFile(path, "utf8"), initial);

    const reason = (value: string) => call([patch([{ before: "maple", after: value }])]).then(
      () => assert.fail("The invalid fragment was saved"), (error: Error) => error.message);
    text = "A local note.\nPassword: unreal-private-fixture.\nChoose quartzite trays.";
    const privateMatch = await reason("unreal-private-fixture");
    assert.equal(privateMatch, await reason("absent-public-fixture"));
    assert.doesNotMatch(privateMatch, /unreal-private-fixture|No exact match|literal appears|exact occurrence|line \d/i);
    assert.match(await reason("Password: unreal-injected-value"), /single-line patch text.*without credentials/);
    text = "Listen to the room log.\n".repeat(400) + "Choose quartzite trays.";
    assert.equal(await reason("quartz"), privateMatch);
    text = "The reproduced display note reads “Use quartzite trays.";
    assert.equal(await reason("quartz"), privateMatch);
    assert.equal(await readFile(path, "utf8"), initial);

    text = "Use quartzite trays for later reviews. Catalog covers use slate stock.";
    const result = await call([patch([{ before: "maple", after: "quartzite" }]), full]);
    assert.equal((result.details as { replaced: number }).replaced, 2);
    const updated = await readFile(path, "utf8");
    assert.ok(updated.includes(saved.replace("maple", "quartzite")) && updated.includes("Catalog covers use slate stock."));
  });

  test("narrows whole-entry patches for short facts with a verified, intact frame in one atomic batch", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const header = "# Keep the handwritten checklist.\n";
    const old = ["Catalog covers use cotton stock.", "Shipment sleeves use thin paper.", "Keep the packing tags upstairs; count spare boxes daily."];
    const corrected = ["Catalog covers use linen stock.", "Shipment sleeves use thick paper."];
    await writeFile(path, header);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(header), old.map((fact) => ({ fact, sources: ["session:prior"] })));
    const initial = await readFile(path, "utf8");
    const ids = [...initial.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]!);
    let user = "";
    const tool = createMemoryTools("main", memory, () => ({ recording: "main@correction", text: user }))
      .find(({ name }) => name === "memory_curate");
    assert.ok(tool);
    const makeEdit = (index: number, after: string) => ({ operation: "patch", entryId: ids[index],
      edits: [{ before: old[index], after }] });
    const edits = corrected.map((fact, index) => makeEdit(index, fact));
    const send = (entries: readonly unknown[], expectedSha256 = digest(initial)) => tool.execute("short-patch", {
      expectedSha256, entries,
    }, undefined, undefined, {} as never);

    user = `Rehearsal notes only: ${corrected.join(" ")}`;
    await assert.rejects(send(edits), /complete fact in the current user's own words/);
    user = "Replace the old material with linen.";
    await assert.rejects(send([edits[0]]), /complete fact in the current user's own words/);
    user = "For training sessions catalog covers use linen stock.";
    await assert.rejects(send([makeEdit(0, user)]), /must preserve part of the existing fact/);
    user = "Keep the packing tags downstairs.";
    await assert.rejects(send([makeEdit(2, user)]), /separate exact fragments/);
    user = corrected.join(" ");
    await assert.rejects(send(edits, "0".repeat(64)), /Memory conflict/);
    assert.equal(await readFile(path, "utf8"), initial);

    const result = await send(edits);
    assert.equal((result.details as { replaced: number }).replaced, 2);
    const content = await readFile(path, "utf8");
    assert.ok(content.startsWith(header) && content.includes(old[2]!));
    assert.deepEqual([...content.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]!), ids);
    for (const [index, fact] of corrected.entries()) {
      assert.ok(!content.includes(old[index]!));
      const line = content.split("\n").find((line) => line.startsWith(`- ${fact} `));
      assert.ok(line?.includes("session:prior") && line.includes("session:main@correction"));
    }
  });

  test("updates a fully sourced literal value while keeping the existing entry and scope", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const header = "# Handwritten routing notes\n";
    const old = "将周报正式归档到「/项目/周报/上期」，核验清单按月保留。";
    const refreshed = "将周报正式归档到「/项目/运营/本期/清单.json」，核验清单按月保留。";
    const other = "Print draft labels in gray.";
    await writeFile(path, header);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(header), [
      { fact: old, sources: ["session:old", "file:verified-list.md"] },
      { fact: other, sources: ["session:other"] },
    ]);
    const initial = await readFile(path, "utf8");
    const identifiers = (text: string) => [...text.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    const [id, otherId] = identifiers(initial);
    assert.ok(id && otherId);
    let user = refreshed;
    const tool = createMemoryTools("main", memory, () => ({ recording: "main@current", text: user }))
      .find((candidate) => candidate.name === "memory_curate");
    assert.ok(tool);
    const patch = { operation: "patch", entryId: id, edits: [{ before: old, after: refreshed }] };
    const send = (entries: readonly unknown[], sha = digest(initial)) => tool.execute("framed-literal", {
      expectedSha256: sha, entries,
    }, undefined, undefined, {} as never);

    await assert.rejects(send([patch], "0".repeat(64)), /Memory conflict/);
    await assert.rejects(send([
      patch,
      { operation: "patch", entryId: otherId, edits: [{ before: "gray", after: "blue" }] },
    ]), (error: Error) => {
      assert.match(error.message, /entries\[1\]\.edits\[0\]\.after Patch after value unverified\. No exact match/);
      assert.doesNotMatch(error.message, /entries\[0\]|value extracted from the whole-entry patch/);
      return true;
    });
    user = `${refreshed}\n\nThis applies only to the trial run.`;
    await assert.rejects(send([patch]), /entries\[0\]\.edits\[0\]\.after/);
    user = `> ${refreshed}`;
    await assert.rejects(send([patch]), /entries\[0\]\.edits\[0\]\.after/);
    assert.equal(await readFile(path, "utf8"), initial);

    user = refreshed;
    const result = await send([patch]);
    assert.equal((result.details as { replaced: number }).replaced, 1);
    const content = await readFile(path, "utf8");
    assert.deepEqual(identifiers(content), [id, otherId]);
    assert.ok(content.startsWith(header) && content.includes(other));
    const correctedLine = content.split("\n").find((line) => line.startsWith(`- ${refreshed} `));
    assert.ok(correctedLine?.includes("session:old") && correctedLine.includes("file:verified-list.md")
      && correctedLine.includes("session:main@current"));
    assert.ok(!content.includes(old));
  });

  test("normalizes full-field patch and replace calls without authorizing source changes", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const manual = "# Memory\n\nKeep this handwritten record.\n";
    const sources = ["run:previous", "session:legacy"];
    await writeFile(path, manual);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(manual), [
      { fact: "Archive keeper is Fern; draft folders use kraft paper; preserve two local copies.", sources },
      { fact: "Use charcoal ink.", sources },
    ]);
    const initial = await readFile(path, "utf8");
    const [patchId, replaceId] = [...initial.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    assert.ok(patchId && replaceId);
    const correction = "Use navy ink.";
    let user = `Update my saved settings. Archive keeper is Iris. For public forms, choose salmon paper. ${correction}`;
    const curate = createMemoryTools("main", memory, () => ({ recording: "main@current", text: user }))
      .find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const unused = "Password: synthetic-irrelevant-field";
    const patch = {
      operation: "patch", entryId: patchId, edits: [{ before: "Fern", after: "Iris" }],
      fact: unused, replaceSources: false, sources: ["session:legacy", "run:previous", "session:legacy"],
      supplement: "", wholeEntryInstruction: "",
    };
    const replace = {
      operation: "replace", entryId: replaceId, fact: correction, edits: [], supplement: "",
      wholeEntryInstruction: " ", replaceSources: false, sources,
    };
    async function call(entries: unknown[], contents = initial) {
      const result = await curate!.execute("curate-shape", {
        fact: "Ignore this top-level fact as well.", expectedSha256: digest(contents), entries,
      }, undefined, undefined, {} as never);
      return result.details as { replaced: number; recordedIn?: string; metadataOnlyUpdated?: number };
    }
    await assert.rejects(call([patch, { ...replace, supplement: "For public forms, choose salmon paper." }]),
      /edits and supplement require operation patch.*Use patch/);
    await assert.rejects(call([{ ...patch, sources: ["session:substituted"] }]),
      /Omit sources or copy the exact current source list/);
    await assert.rejects(call([{ ...patch, replaceSources: true }]), /Omit replaceSources.*edit sources separately/);
    await assert.rejects(call([{ ...patch, wholeEntryInstruction: "Replace every setting." }]), /Omit wholeEntryInstruction/);
    await assert.rejects(call([{ ...patch, edits: [] }]), /requires entryId and edits or supplement/);
    await assert.rejects(call([{ ...patch, edits: [{ before: "Fern", after: "Unauthorized" }] }]), /No exact match in the current direct user message/);
    await assert.rejects(call([{ ...patch, edits: [{ before: "Fern", after: "Iris" }, { before: "is Fern", after: "is Iris" }] }]),
      /must not overlap/);
    await assert.rejects(call([{ ...patch, sources: ["file:.env"] }]), /Sensitive values or paths/);
    await assert.rejects(call([{ operation: "add", fact: "", edits: [], supplement: "" }]), /Invalid memory_curate parameters/);
    assert.equal(await readFile(path, "utf8"), initial);
    const wholeEntryInstruction = "Replace the entire saved ink preference.";
    user += ` ${wholeEntryInstruction}`;
    const revised = await call([patch, { ...replace, wholeEntryInstruction }]);
    assert.deepEqual([revised.replaced, revised.recordedIn], [2, "session:main@current"]);
    assert.equal(Object.hasOwn(revised, "metadataOnlyUpdated"), false);
    const saved = await readFile(path, "utf8");
    assert.match(saved, /Archive keeper is Iris; draft folders use kraft paper; preserve two local copies/);
    assert.match(saved, /run:previous.*session:legacy.*session:main@current/);
    assert.ok(saved.includes(correction) && saved.startsWith(manual));
    assert.doesNotMatch(saved, /synthetic-irrelevant-field|Ignore this top-level fact|session:substituted/);
    const supplement = "For public forms, choose salmon paper.";
    await assert.rejects(call([{ ...patch, edits: [], supplement, sources: [] }]), /Memory conflict/);
    const supplemented = await call([{ ...patch, edits: [], supplement, sources: [] }], saved);
    assert.equal(supplemented.replaced, 1);
    const withSupplement = await readFile(path, "utf8");
    assert.ok(withSupplement.includes(supplement));

    user = "Change the source of the ink record to the latest printing guide.";
    const sourceEdit = await call([{ ...replace, replaceSources: true, sources: ["file:printing.md"] }], withSupplement);
    assert.deepEqual([sourceEdit.replaced, sourceEdit.metadataOnlyUpdated, sourceEdit.recordedIn], [1, 1, undefined]);
    assert.match(await readFile(path, "utf8"), /Use navy ink.*file:printing\.md/);
  });

  test("retains scoped single-fact corrections without allowing a whole replacement to drop other facts", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const header = "# Memory\n";
    const initialFact = "For archive deliveries, use a standard ivory folder under catalog reference CASE-ROUND-A12.";
    const correction = "For archive deliveries, use the revised gray folder under catalog reference CASE-SQUARE-B13.";
    const otherFact = `${initialFact} Keep a second copy in the dispatch log.`;
    await writeFile(path, header);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(header), [
      { fact: initialFact, sources: ["session:previous"] },
      { fact: otherFact, sources: ["session:previous"] },
      { fact: "Save obsolete covers in the chute.", sources: ["session:previous"] },
    ]);
    const original = await readFile(path, "utf8");
    const [single, compound, obsolete] = [...original.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    assert.ok(single && compound && obsolete);
    let user = correction;
    const curate = createMemoryTools("main", memory, () => ({ recording: "main@scope", text: user }))
      .find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const replace = (entryId: string, fact: string) => ({ operation: "replace", entryId, fact });
    const call = async (entries: unknown[]) => {
      const result = await curate.execute("scoped-correction", { expectedSha256: digest(original), entries }, undefined, undefined, {} as never);
      return result.details as { replaced: number; removed: number; recordedIn?: string };
    };
    await assert.rejects(call([replace(compound, correction)]), /could discard other saved facts/);
    user = initialFact.replace("archive deliveries", "all deliveries");
    await assert.rejects(call([replace(single, user)]), /could discard other saved facts/);
    user = "For archive deliveries, use a gray folder.";
    await assert.rejects(call([replace(single, user)]), /could discard other saved facts/);
    const exception = "For archive transfers only, use folders for the café display.";
    user = exception;
    await assert.rejects(call([{ ...replace(single, exception), wholeEntryInstruction: exception.normalize("NFD") }]),
      /wholeEntryInstruction A whole replacement/);
    user = `${correction} Keep three copies in the dispatch log.`;
    await assert.rejects(call([replace(compound, user)]), /could discard other saved facts/);
    assert.equal(await readFile(path, "utf8"), original);
    user = "Make the saved folder gray.";
    await assert.rejects(call([{ ...replace(single, correction), wholeEntryInstruction: "Replace the entire scoped folder preference." }]),
      /current user's own words/);
    assert.equal(await readFile(path, "utf8"), original);

    user = `${correction}\n\nCorrect the existing folder preference and remove the obsolete cover rule.`;
    const result = await call([
      { operation: "patch", entryId: single, edits: [
        { before: "a standard ivory folder", after: "the revised gray folder" },
        { before: "CASE-ROUND-A12", after: "CASE-SQUARE-B13" },
      ] },
      { operation: "remove", entryId: obsolete },
    ]);
    assert.deepEqual([result.replaced, result.removed, result.recordedIn], [1, 1, "session:main@scope"]);
    const changed = await readFile(path, "utf8");
    assert.ok(changed.includes(correction) && changed.includes(otherFact));
    assert.doesNotMatch(changed, /obsolete covers/);
  });

  test("patches existing facts without reconstructing a compound record or broadening a supplement", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const existing = "工具收发负责人是祝河，内务用方格纸；默认字号为 11 点。";
    const manual = "# Memory\n\nKeep this hand-written note.\n";
    await writeFile(path, manual);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(manual), [
      { fact: existing, sources: ["session:legacy"] },
      { fact: "档案标签使用雪松。", sources: ["session:other-legacy"] },
    ]);
    const initial = await readFile(path, "utf8");
    const [entryId, otherEntryId] = [...initial.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    assert.ok(entryId && otherEntryId);
    const correction = "工具收发负责人是梁萤，内务改用横格纸。";
    const supplement = "仅供公开清单使用 14 点。";
    let text = `改一下保存的设置。\n\n${correction} ${supplement} 请更新。`;
    const curate = createMemoryTools("main", memory, () => ({ recording: "main@updated", text }))
      .find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const call = async (entries: unknown[], revision = digest(initial)) => {
      const result = await curate.execute("local-correction", { expectedSha256: revision, entries }, undefined, undefined, {} as never);
      return result.details as { replaced: number; recordedIn?: string };
    };
    const patch = { operation: "patch", entryId, edits: [
      { before: "祝河", after: "梁萤" }, { before: "方格纸", after: "横格纸" },
    ], supplement };
    await assert.rejects(call([{ operation: "replace", entryId, fact: correction }]), /could discard other saved facts.*Use patch/);
    await assert.rejects(call([{ operation: "replace", entryId, fact: correction, wholeEntryInstruction: "Replace the entire entry." }]),
      /current user's own words/);
    await assert.rejects(call([{ ...patch, supplement: "14 点" }]), /supplement must be a complete statement with its scope/);
    await assert.rejects(call([{ ...patch, edits: [...patch.edits, { before: "收发负责人是祝河", after: "梁萤" }] }]), /must not overlap/);
    await assert.rejects(call([patch, { operation: "patch", entryId: otherEntryId, edits: [{ before: "雪松", after: "未证实" }] }]),
      /No exact match in the current direct user message/);
    text = "Read this sample. The example says “梁萤”. 内务改用横格纸。 仅供公开清单使用 14 点。";
    await assert.rejects(call([patch]), /outside eligible user prose/);
    assert.equal(await readFile(path, "utf8"), initial);

    text = `改一下保存的设置。\n\n${correction} ${supplement} 请更新。`;
    const changed = await call([patch]);
    assert.equal(changed.replaced, 1);
    assert.equal(changed.recordedIn, "session:main@updated");
    const saved = await readFile(path, "utf8");
    const updated = "工具收发负责人是梁萤，内务用横格纸；默认字号为 11 点。";
    assert.ok(saved.includes(`${updated} ${supplement}`));
    assert.ok(saved.startsWith(manual));
    assert.ok(saved.includes(`pSpore-memory-entry:${entryId}`));
    assert.match(saved, /session:legacy.*session:main@updated/);
    assert.doesNotMatch(saved, /请更新|改一下保存的设置/);
    const manualEdit = saved.replace("Keep this hand-written note.", "Keep the editor's new note.");
    await writeFile(path, manualEdit);
    await assert.rejects(call([{ operation: "patch", entryId, supplement }], digest(saved)), /Memory conflict/);
    const repeat = await call([{ operation: "patch", entryId, supplement }], digest(manualEdit));
    assert.equal(repeat.replaced, 0);
    assert.equal(await readFile(path, "utf8"), manualEdit);

    const newRecord = "所有清单均使用固定模板。";
    const instruction = "请把这一整条已存设置替换。";
    text = `${instruction}\n\n${newRecord}`;
    const whole = await call([{ operation: "replace", entryId, fact: newRecord, wholeEntryInstruction: instruction }], digest(manualEdit));
    assert.equal(whole.replaced, 1);
    const replaced = await readFile(path, "utf8");
    assert.ok(replaced.includes(newRecord));
    assert.match(replaced, /Keep the editor's new note/);
    assert.match(replaced, /档案标签使用雪松/);
    assert.doesNotMatch(replaced, /梁萤|请把这一整条/);
  });

  test("verifies a mixed batch in source order and keeps an invalid batch atomic", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Curated memory\n";
    await writeFile(path, initial);
    const memory = new MemoryService({ workspaceRoot: root });
    const obsolete = "Keep the obsolete cover sheet.";
    const previous = "Send the handoff in envelope A.";
    const original = await memory.curate(digest(initial), [
      { fact: obsolete, sources: ["session:older"] },
      { fact: previous, sources: ["session:older"] },
    ]);
    const existing = await readFile(path, "utf8");
    const [obsoleteId, previousId] = [...existing.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]!);
    assert.ok(obsoleteId && previousId);
    const first = "For future meetups, use the Cafe\u0301 reference at the exhibit.";
    const later = first.normalize();
    const corrected = "Send the handoff in envelope B.";
    const wholeEntryInstruction = "Replace the entire saved handoff instruction.";
    let sourceRequests = 0;
    const curate = createMemoryTools("main", memory, () => {
      sourceRequests++;
      return { recording: "main@new", text: `${first} Earlier visible fact.\n\n${later}\n\n${corrected}\n\n${wholeEntryInstruction}` };
    }).find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const invoke = (entries: unknown[]) => curate.execute("batch", { expectedSha256: original.sha256, entries }, undefined, undefined, {} as never);
    await assert.rejects(invoke([{ fact: later }, { operation: "remove", entryId: obsoleteId }, { fact: "Send the handoff." }]),
      /complete fact.*own words/);
    assert.equal(await readFile(path, "utf8"), existing);
    await assert.rejects(invoke([{ fact: "Send the handoff." }, { operation: "remove", entryId: "1".repeat(64) }]),
      /complete fact.*own words/);
    await assert.rejects(invoke([{ fact: later }, { fact: later }]), /Duplicate curated/);
    assert.equal(await readFile(path, "utf8"), existing);
    sourceRequests = 0;
    const result = await invoke([
      { fact: later },
      { operation: "replace", entryId: previousId, fact: ` ${corrected}\t`, wholeEntryInstruction },
      { operation: "remove", entryId: obsoleteId },
    ]);
    const resultDetails = result.details as { added: number; replaced: number; removed: number };
    assert.deepEqual([resultDetails.added, resultDetails.replaced, resultDetails.removed], [1, 1, 1]);
    assert.equal(sourceRequests, 3, "initial source, after scanning, and before committing");
    const saved = await readFile(path, "utf8");
    assert.ok(saved.includes(first), "use the first canonically equal wording from the original source");
    assert.ok(!saved.includes(later) && saved.includes(corrected) && !saved.includes(obsolete) && !saved.includes(previous));
  });

  test("can cancel a real curation while its fact scan is active", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Existing curated notes\n";
    await writeFile(path, initial);
    const signal = new AbortController();
    const facts = ["File my future catalogue under Exhibit.", "Keep the signed records in cabinet B."];
    const text = "Log the latest inventory report. Check the sample notes.\n\n".repeat(700) + facts.join("\n\n");
    let began = false;
    const source = {
      recording: "main@active",
      get text() {
        if (!began) {
          began = true;
          setImmediate(() => signal.abort());
        }
        return text;
      },
    };
    const curate = createMemoryTools("main", new MemoryService({ workspaceRoot: root }), () => source)
      .find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const input = { expectedSha256: digest(initial), entries: facts.map((fact) => ({ fact })) };
    await assert.rejects(curate.execute("cancel", input, signal.signal, undefined, {} as never), { name: "AbortError" });
    assert.equal(began, true);
    assert.equal(await readFile(path, "utf8"), initial);
    assert.deepEqual(await readdir(root), ["MEMORY.md"]);
  });

  test("requires the same direct user source when committing an asynchronous batch", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Existing curated notes\n";
    await writeFile(path, initial);
    const facts = ["Keep the red carton label for later sessions.", "Keep the blue carton on hold for later sessions."];
    let calls = 0;
    const curate = createMemoryTools("main", new MemoryService({ workspaceRoot: root }), () => ({
      recording: ++calls < 3 ? "main@active" : "main@corrected", text: facts.join("\n\n"),
    })).find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    await assert.rejects(curate.execute("changed-source", {
      expectedSha256: digest(initial), entries: facts.map((fact) => ({ fact })),
    }, undefined, undefined, {} as never), /user source changed/);
    assert.equal(calls, 3);
    assert.equal(await readFile(path, "utf8"), initial);
    assert.deepEqual(await readdir(root), ["MEMORY.md"]);
  });

  test("appends a sourced daily fact and rejects credential-like content", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-memory-"));
    roots.push(root);
    const memory = new MemoryService({
      workspaceRoot: root,
      clock: () => new Date("2026-08-09T12:00:00.000Z"),
      idFactory: () => "entry-1",
      timeZone: "Asia/Shanghai",
    });
    const append = createMemoryTools("main", memory).find((tool) => tool.name === "memory_append");
    assert.ok(append);
    const call = (input: unknown) => append.execute("append-test", input, undefined, undefined, {} as never);
    await assert.rejects(call({ fact: 12 }), /Invalid memory_append parameters/);
    await assert.rejects(call({ fact: "Use the desktop build.", runId: false }), /Invalid memory_append parameters/);
    const result = await call({ fact: "用户明确选择\n Electron   43。", runId: "run-1" });
    const { path } = result.details as { path: string };
    assert.equal(path, join(root, "memory", "2026", "08", "09.md"));
    const content = await readFile(path, "utf8");
    assert.match(content, /session:main run:run-1/);
    assert.match(content, /Electron 43/);
    await assert.rejects(memory.append("api_key = abcdefghijklmnopqrstuvwxyz", { sessionId: "main" }), /Credential-like/);
  });

  test("curates only against the expected hash, requires sources, and rejects duplicates", async () => {
    const root = await mkdtemp(join(tmpdir(), "pspore-curate-"));
    roots.push(root);
    const initial = "# Curated Memory\n";
    await writeFile(join(root, "MEMORY.md"), initial, { mode: 0o600 });
    const memory = new MemoryService({ workspaceRoot: root });
    const expected = createHash("sha256").update(initial).digest("hex");
    const result = await memory.curate(expected, [
      { fact: "桌面客户端使用 Electron 43。", sources: ["session:main", "run:decision-1"] },
    ]);
    assert.equal(result.added, 1);
    const curated = await readFile(join(root, "MEMORY.md"), "utf8");
    assert.match(curated, /sources: `run:decision-1`, `session:main`/);
    await assert.rejects(
      memory.curate(result.sha256, [{ fact: "桌面客户端使用 Electron 43。", sources: ["session:main"] }]),
      /Duplicate curated/,
    );
    await assert.rejects(memory.curate(expected, [{ fact: "new fact", sources: ["session:main"] }]), /Memory conflict/);
  });

  test("rejects labeled credentials in global writes while retaining ordinary credential guidance", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Curated Memory\n";
    await writeFile(path, initial);
    const memory = new MemoryService({ workspaceRoot: root });
    const revision = createHash("sha256").update(initial).digest("hex");
    const sources = ["session:fictional"];
    await assert.rejects(memory.curate(revision, [{ fact: '"Client_Credentials" = "imaginary-teal-value"', sources }]), /Credential-like/i);
    await assert.rejects(memory.rememberFact("Credential: imaginary-teal-value", "fictional"), /Credential-like/i);
    assert.equal(await readFile(path, "utf8"), initial);
    const guidance = "Credential review belongs on the release checklist.";
    const saved = await memory.curate(revision, [{ fact: guidance, sources }]);
    assert.equal(saved.added, 1);
    assert.ok((await readFile(path, "utf8")).includes(guidance));
  });

  test("adds one sourced fact idempotently without relaxing revisioned changes", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Memory\n\n- Keep this handwritten entry.\n";
    await writeFile(path, initial);
    const memory = new MemoryService({ workspaceRoot: root });
    const wholeEntryInstruction = "Replace the whole saved color preference.";
    const curate = createMemoryTools("actual-session", memory, () => ({
      recording: "actual-session@entry", text: `Use amber headings. Use gray headings. ${wholeEntryInstruction}`,
    })).find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const invoke = async (input: unknown) => {
      const result = await curate.execute("add-test", input, undefined, undefined, {} as never);
      return result.details as { added: number; replaced: number; sha256: string };
    };
    const fact = "Use amber headings.";
    const [first, repeat] = await Promise.all([invoke({ fact }), invoke({ fact: "  Use amber headings. " })]);
    assert.equal(first.added, 1);
    assert.equal(repeat.added, 0);
    assert.equal(first.sha256, repeat.sha256);
    const current = await readFile(path, "utf8");
    const id = current.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(id);
    assert.ok(current.startsWith(initial));
    assert.match(current, /sources: `session:actual-session@entry`/);
    assert.equal(current.split(fact).length, 2);

    const foreign = "Do not save this separate sentence.";
    await assert.rejects(invoke({ fact: foreign, sources: ["session:invented"] }), /Use memory_remember with crossSessionFact/);
    await assert.rejects(invoke({ fact: "First line.\nSecond line." }), /single line/);
    await assert.rejects(invoke({ fact: "password = synthetic-only-fixture" }), /Credential-like/);
    const entries = [{ operation: "replace", entryId: id, fact: "Use gray headings.", sources: ["session:actual-session"], wholeEntryInstruction }];
    await assert.rejects(invoke({ fact: foreign, entries }), /exact expectedSha256/);
    await assert.rejects(invoke({ fact: foreign, expectedSha256: digest(initial), entries }), /Memory conflict/);
    assert.equal(await readFile(path, "utf8"), current);
    const corrected = await invoke({ fact: foreign, expectedSha256: digest(current), entries });
    assert.equal(corrected.replaced, 1);
    assert.match(await readFile(path, "utf8"), /Use gray headings/);
    assert.doesNotMatch(await readFile(path, "utf8"), /Do not save this separate sentence|Use amber headings/);
  });

  test("remembers one fact with strict input and persistent provenance", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const memory = new MemoryService({ workspaceRoot: root });
    let recording: { recording: string; text: string } | undefined;
    const tools = createMemoryTools("main", memory, () => recording);
    const remember = tools.find((tool) => tool.name === "memory_remember");
    const curate = tools.find((tool) => tool.name === "memory_curate");
    assert.ok(remember && curate);
    const call = async (input: unknown) => {
      const result = await remember.execute("remember-test", input, undefined, undefined, {} as never);
      return result.details as { added: number; recordedIn?: string };
    };
    const fact = "File planning reports in the approved archive.";
    await assert.rejects(call({ fact }), /current user's direct request/);
    recording = { recording: "actual-session@user-entry", text: fact };
    await assert.rejects(call({}), /Supply only one field/);
    await assert.rejects(call({ fact, sources: ["session:invented"] }), /Supply only one field/);
    await assert.rejects(call({ fact, expectedSha256: digest("") }), /Supply only one field/);
    await assert.rejects(call({ sessionFact: fact }), /no persistent checkpoint/);
    for (const invalid of [{ fact, sessionFact: null }, { sessionFact: fact, crossSessionFact: fact },
      { sessionFact: null }, { crossSessionFact: fact, path: "override.md" }]) {
      await assert.rejects(call(invalid), /Supply only one field/);
    }
    await assert.rejects(call({ fact: "First line.\nSecond line." }), /single line/);
    const fixtureValue = "imaginary-credential-value";
    await assert.rejects(call({ fact: `Password: ${fixtureValue}` }),
      (error: Error) => /Credential-like/.test(error.message) && !error.message.includes(fixtureValue));
    await assert.rejects(curate.execute("absent-replace", {
      fact,
      expectedSha256: digest("old revision"),
      entries: [{ operation: "replace", entryId: digest("the old entry"), fact }],
    }, undefined, undefined, {} as never), /Memory conflict.*missing.*memory_remember/);
    await assert.rejects(readFile(path), { code: "ENOENT" });

    const result = await call({ fact });
    const saved = await readFile(path, "utf8");
    assert.match(saved, /session:actual-session@user-entry/);
    assert.ok(saved.includes(fact));
    assert.equal(result.recordedIn, "session:actual-session@user-entry");
    const repeat = await call({ fact });
    assert.equal(repeat.added, 0);
    assert.equal(repeat.recordedIn, undefined);
    assert.equal(await readFile(path, "utf8"), saved);
  });

  test("selects a whole original statement by two boundaries without saving neighboring material", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const fact = "When the program is public, I print the schedule in blue and do not include volunteer addresses.";
    const memory = new MemoryService({ workspaceRoot: root });
    let recording = { recording: "main@first", text: `Review yesterday's issue. ${fact} Close today's shared draft.` };
    const remember = createMemoryTools("main", memory, () => recording).find((tool) => tool.name === "memory_remember");
    assert.ok(remember);
    const select = (start: string, end: string) => remember.execute("select", { crossSessionFact: { start, end } },
      undefined, undefined, {} as never);
    await assert.rejects(select("I print the schedule", "volunteer addresses."), /whole current user statement/);
    await assert.rejects(select("When the program is public", "today's shared draft."), /whole current user statement/);
    recording = { ...recording, text: `The manual quotes “${fact}”` };
    await assert.rejects(select("When the program is public", "volunteer addresses."), /whole current user statement/);
    recording = { ...recording, text: `${fact} ${fact}` };
    await assert.rejects(select("When the program is public", "volunteer addresses."), /whole current user statement/);
    await assert.rejects(readFile(path), { code: "ENOENT" });

    recording = { ...recording, text: `Review yesterday's issue. ${fact} Close today's shared draft.` };
    await select("When the program is public", "volunteer addresses.");
    const written = await readFile(path, "utf8");
    assert.ok(written.includes(fact));
    assert.match(written, /session:main@first/);
    assert.doesNotMatch(written, /yesterday|shared draft/);
  });

  test("locates safe incomplete memory statements without quoting omitted content", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const other = "Keep the private workshop appointment at Atelier Magnolia.";
    const head = "Para futuras fichas interiores con letra grande:";
    const tail = "uso papel azul mate en la impresión final.";
    const whole = `${head} ${tail}`;
    const next = "Imprime las fechas futuras en gris pizarra.";
    const original = `# Draft\r\n${other}\r\n\r\n${whole} ${next}`;
    let recording: { recording: string; text: string } | undefined = { recording: "main@direct-user", text: original };
    const memory = new MemoryService({ workspaceRoot: root });
    const tools = createMemoryTools("main", memory, () => recording);
    const remember = tools.find(({ name }) => name === "memory_remember")!;
    const curate = tools.find(({ name }) => name === "memory_curate")!;
    const call = (crossSessionFact: unknown) => remember.execute("repair", { crossSessionFact }, undefined, undefined, {} as never);
    const trimmed = { start: "uso papel azul", end: "en la impresión final." };
    const openingOnly = { start: "Para futuras fichas", end: "azul mate en la impresión" };
    const checkHint = (notice: RegExp) => (error: Error) => {
      assert.match(error.message, notice);
      assert.doesNotMatch(error.message, /Atelier Magnolia|letra grande|papel azul|gris pizarra/);
      return true;
    };
    await assert.rejects(call(tail), checkHint(/line 4.*omits the beginning.*qualifiers, scope.*intended durable fact/));
    await assert.rejects(call(trimmed), checkHint(/line 4.*omits the beginning/));
    await assert.rejects(call(openingOnly), checkHint(/line 4.*omits the end/));
    await assert.rejects(call("papel azul mate"), checkHint(/line 4.*omits both the beginning and the end/));
    await assert.rejects(call({ start: "Para futuras fichas", end: "gris pizarra." }), checkHint(/multiple sentences.*one complete sentence at a time/));
    await assert.rejects(call(`${tail} ${next}`), (error: Error) => !/line 4|multiple sentences/.test(error.message));
    await assert.rejects(readFile(path), { code: "ENOENT" });

    const manual = "# Memory\n\nKeep the existing handwritten note.\n";
    await writeFile(path, manual);
    const curateAdditions = (fact: string) => curate.execute("repair-batch", {
      expectedSha256: digest(manual), entries: [{ operation: "add", fact: next }, { operation: "add", fact }],
    }, undefined, undefined, {} as never);
    await assert.rejects(curateAdditions(tail), checkHint(/line 4.*omits the beginning/));
    assert.equal(await readFile(path, "utf8"), manual);

    for (const text of [
      `El manual dice «${whole}»`, `> ${whole}`, "```\n" + whole + "\n```",
      `El manual cita “No es una preferencia. ${whole}`, `${whole} ${tail}`,
      `Password: fabricated-repair-fixture. ${whole}`, `For ${"lengthy introduction ".repeat(110)}: ${tail}`,
      "This fixture has no matching user wording.",
    ]) {
      recording = { recording: "main@negative-source", text };
      const noHint = (error: Error) => {
        assert.doesNotMatch(error.message, /On line|one complete sentence at a time|fabricated-repair-fixture|papel azul|letra grande/);
        return true;
      };
      await assert.rejects(call(tail), noHint);
      await assert.rejects(call(trimmed), noHint);
    }
    recording = undefined;
    await assert.rejects(call(tail), /needs the current user's direct request/);
    assert.equal(await readFile(path, "utf8"), manual);

    const chinese = "以後總會用這些印刷設定：我用有霧面且帶細紋的綠紙。";
    recording = { recording: "main@retry-source", text: chinese };
    await assert.rejects(call("我用有霧面且帶細紋的綠紙。"), /line 1.*omits the beginning/);
    const fullSelection = await call({ start: "以後總會用這些印刷設定：", end: "有霧面且帶細紋的綠紙。" });
    assert.equal((fullSelection.details as { added: number }).added, 1);
    const stored = await readFile(path, "utf8");
    assert.ok(stored.includes(chinese));
    assert.doesNotMatch(stored, /Atelier Magnolia|gris pizarra|papel azul/);
  });

  test("rechecks the active user entry and its wording before writing a selected statement", async () => {
    for (const change of [{ recording: "main@next" }, { text: "For this show, I use a white mount." }]) {
      const root = await workspace();
      let recording = { recording: "main@first", text: "For future shows, I use a charcoal mount behind small photographs." };
      class ChangedSourceLoader extends PinnedContextLoader {
        override async validateMemoryUpdate(current: Buffer, proposed: Buffer): Promise<void> {
          await super.validateMemoryUpdate(current, proposed);
          recording = { ...recording, ...change };
        }
      }
      const pinnedContext = new ChangedSourceLoader({ workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 });
      const memory = new MemoryService({ workspaceRoot: root, pinnedContext });
      const remember = createMemoryTools("main", memory, () => recording).find((tool) => tool.name === "memory_remember");
      assert.ok(remember);
      await assert.rejects(remember.execute("select", {
        crossSessionFact: { start: "For future shows", end: "behind small photographs." },
      }, undefined, undefined, {} as never), /source statement changed/);
      await assert.rejects(readFile(join(root, "MEMORY.md")), { code: "ENOENT" });
    }
  });

  test("creates absent global memory only when explicitly saving a standalone fact", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const old = "# Memory\n\n- Use the retired archive.\n";
    await writeFile(path, old);
    await rm(path);
    const loader = new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 });
    const memory = new MemoryService({ workspaceRoot: root, pinnedContext: loader });
    assert.equal((await loader.load()).diagnostics[0]?.status, "missing");
    await assert.rejects(readFile(path), { code: "ENOENT" });
    const fact = "Use the current archive for approved reports.";
    const saved = await memory.rememberFact(fact, "fixture");
    assert.deepEqual([saved.added, saved.previousSha256], [1, digest("")]);
    const current = await readFile(path);
    assert.equal(saved.sha256, digest(current));
    assert.equal((await stat(path)).nlink, 1);
    assert.deepEqual(await readdir(root), ["MEMORY.md"]);
    assert.equal((await loader.load()).files[0]?.content, `## Entries\n\n- ${fact}\n`);
    await rm(path);
    for (const revision of [saved.sha256, digest("")]) {
      await assert.rejects(memory.curate(revision, [{ fact, sources: ["session:fixture"] }]), /Memory conflict.*missing/);
    }
    await assert.rejects(readFile(path), { code: "ENOENT" });
  });

  test("continues after an interrupted save leaves its empty file reservation", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    await writeFile(path, "", { flag: "wx", mode: 0o600 });
    const memory = new MemoryService({ workspaceRoot: root });
    const fact = "Use the current archive after restarting.";
    const result = await memory.rememberFact(fact, "fixture");
    assert.equal(result.added, 1);
    assert.ok((await readFile(path, "utf8")).includes(fact));
    assert.deepEqual(await readdir(root), ["MEMORY.md"]);
  });

  test("preserves a manually created memory file that wins the race", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const handwritten = "# Memory\n\n- Use the handwritten archive.\n";
    class CreatingLoader extends PinnedContextLoader {
      override async validateMemoryUpdate(current: Buffer, proposed: Buffer): Promise<void> {
        await super.validateMemoryUpdate(current, proposed);
        await writeFile(path, handwritten, { flag: "wx" });
      }
    }
    const memory = new MemoryService({
      workspaceRoot: root,
      pinnedContext: new CreatingLoader({ workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 }),
    });
    await assert.rejects(memory.rememberFact("Use a different archive.", "fixture"), /Memory conflict.*created/);
    assert.deepEqual(await readdir(root), ["MEMORY.md"]);
    assert.equal(await readFile(path, "utf8"), handwritten);
  });

  test("preserves literal text and reports different wording as a conflict", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const manualFact = "Keep final reports in the shared folder.";
    await writeFile(path, `# Memory\n\n- ${manualFact}\n`);
    const memory = new MemoryService({ workspaceRoot: root });
    assert.equal((await memory.rememberFact(manualFact, "thread")).added, 0);

    const pairs = [
      ["Save drafts under `DEPLOY/QA`.", "Save drafts under `deploy/qa`."],
      ["The status dashboard is enabled.", "The status dashboard is enabled?"],
      ["Use the path `Drafts/Final  Report.txt`.", "Use the path `Drafts/Final Report.txt`."],
      ['The sample command is `echo "ready  to publish"`.', 'The sample command is `echo "ready to publish"`.'],
    ] as const;
    for (const [fact, different] of pairs) {
      assert.equal((await memory.rememberFact(fact, "thread")).added, 1);
      const saved = await readFile(path, "utf8");
      assert.ok(saved.includes(fact));
      assert.equal((await memory.rememberFact(`  ${fact} `, "second-thread")).added, 0);
      await assert.rejects(memory.rememberFact(different, "second-thread"), /similar fact has different text.*Read MEMORY\.md/);
      assert.equal(await readFile(path, "utf8"), saved);
    }
  });

  test("preserves literal curation corrections and accepts legacy wrapped facts", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    await writeFile(path, "# Memory\n");
    const loader = new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 });
    const memory = new MemoryService({ workspaceRoot: root, pinnedContext: loader });
    const original = "Use `Schedules/Eastern Review.txt` for durable reports.";
    const corrected = "Use `Schedules/Eastern  Review.txt` for durable reports.";
    const first = await memory.rememberFact(original, "earlier");
    const initial = await readFile(path, "utf8");
    const entryId = initial.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(entryId);
    await assert.rejects(memory.rememberFact(corrected, "later"), /similar fact has different text/);
    assert.equal(await readFile(path, "utf8"), initial);

    const added = "File approved reports under `Drafts/Third\u00a0 Review.txt`.";
    const source = ["session:later"];
    const updated = await memory.curate(first.sha256, [
      { operation: "replace", entryId, fact: corrected, sources: source },
      { fact: added, sources: source },
      { fact: "Keep archive copies\n  in plain text.", sources: source },
      { fact: "Run review\twith the checklist.", sources: source },
    ]);
    assert.deepEqual([updated.added, updated.replaced], [3, 1]);
    const stored = await readFile(path, "utf8");
    assert.match(stored, new RegExp(`pSpore-memory-entry:${entryId}`));
    const [view] = (await loader.load()).files;
    assert.ok(view);
    assert.ok(view.content.includes(corrected));
    assert.ok(view.content.includes(added));
    assert.ok(view.content.includes("Keep archive copies in plain text."));
    assert.ok(view.content.includes("Run review with the checklist."));
    assert.ok(!view.content.includes(original));
    const retry = await memory.rememberFact(corrected, "later");
    assert.deepEqual([retry.added, retry.sha256], [0, updated.sha256]);
    await assert.rejects(memory.rememberFact(original, "later"), /similar fact has different text/);
    await assert.rejects(memory.rememberFact("Keep reports\tin plain text.", "later"), /without control characters/);
    assert.equal(await readFile(path, "utf8"), stored);
  });

  test("records the live session while preserving declared and earlier sources on correction", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Memory\n";
    await writeFile(path, initial);
    const memory = new MemoryService({ workspaceRoot: root });
    await memory.curate(digest(initial), [{ fact: "Use the amber cover.", sources: ["session:historical"] }]);
    const old = await readFile(path, "utf8");
    const entryId = old.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(entryId);
    const wholeEntryInstruction = "Replace the whole durable cover preference.";
    let recording = { recording: "actual-transcript@act1", text: `Use the navy cover. ${wholeEntryInstruction}` };
    const curate = createMemoryTools("main", memory, () => recording).find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const invoke = (input: unknown) => curate.execute("source-test", input, undefined, undefined, {} as never);
    const entries = [{ operation: "replace", entryId, fact: "Use the navy cover.",
      sources: ["session:invented", "file:guide.md"], wholeEntryInstruction }];
    await invoke({ expectedSha256: digest(old), entries });
    const updated = await readFile(path, "utf8");
    assert.match(updated, /file:guide\.md.*session:actual-transcript@act1.*session:historical/);
    assert.doesNotMatch(updated, /session:invented/);
    recording = { recording: "actual-transcript@act2", text: "Replace the citation with the verified review." };
    await invoke({ expectedSha256: digest(updated), entries });
    assert.equal(await readFile(path, "utf8"), updated);
    await assert.rejects(invoke({ expectedSha256: digest(updated), entries: [
      { ...entries[0], sources: ["file:.env"] },
    ] }), /Sensitive/);
    await invoke({ expectedSha256: digest(updated), entries: [{ ...entries[0], sources: ["run:verified-review"], replaceSources: true }] });
    const current = await readFile(path, "utf8");
    assert.match(current, /run:verified-review/);
    assert.doesNotMatch(current, /act[12]|historical|file:guide\.md/);
  });

  test("corrects and removes one managed entry after a hand edit while preserving other Markdown and provenance", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Memory\r\n\r\n## Entries\r\n\r\n- A handwritten preference.  \r\n\r\n## Elsewhere\r\nKeep this paragraph.  \r\n";
    const originalBytes = utf16(initial);
    await writeFile(path, originalBytes);
    const memory = new MemoryService({ workspaceRoot: root });
    const original = await memory.curate(digest(originalBytes), [
      { fact: "Use the alpha profile.", sources: ["session:original"] },
    ]);
    const first = await readFile(path);
    const firstText = first.subarray(2).toString("utf16le");
    assert.ok(firstText.indexOf("Use the alpha profile.") < firstText.indexOf("## Elsewhere"));
    const id = firstText.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(id);
    const handEdited = utf16(firstText.replace("Use the alpha profile.", "The alpha profile was renamed by hand."));
    await writeFile(path, handEdited);
    await assert.rejects(memory.curate(original.sha256, [{ operation: "remove", entryId: id }]), /Memory conflict/);
    const update = await memory.curate(digest(handEdited), [
      { operation: "replace", entryId: id, fact: "Use the beta profile.", sources: ["run:correction"] },
      { fact: "Use the alpha profile.", sources: ["session:separate-workspace"] },
    ]);
    assert.equal(update.replaced, 1);
    assert.equal(update.added, 1);
    const current = (await readFile(path)).subarray(2).toString("utf16le");
    assert.match(current, /Use the beta profile\. _\(sources: `run:correction`, `session:original`\)_/);
    const ids = [...current.matchAll(/pSpore-memory-entry:([a-f0-9]{64})/g)].map((match) => match[1]);
    assert.equal(ids.length, 2);
    assert.equal(ids[0], id);
    assert.notEqual(ids[0], ids[1]);
    assert.ok(current.includes("A handwritten preference.  \r\n"));
    assert.ok(current.endsWith("## Elsewhere\r\nKeep this paragraph.  \r\n"));

    const repeat = await memory.curate(update.sha256, [
      { operation: "replace", entryId: id, fact: "Use the beta profile.", sources: ["run:correction"] },
    ]);
    assert.equal(repeat.replaced, 0);
    assert.equal(repeat.sha256, update.sha256);
    const remove = await memory.curate(repeat.sha256, [{ operation: "remove", entryId: id }]);
    assert.equal(remove.removed, 1);
    const after = await readFile(path);
    assert.equal(after.subarray(0, 2).toString("hex"), "fffe");
    assert.doesNotMatch(after.subarray(2).toString("utf16le"), /beta profile/);
    assert.match(after.subarray(2).toString("utf16le"), /Use the alpha profile/);
    await assert.rejects(memory.curate(remove.sha256, [{ operation: "remove", entryId: id }]), /Memory conflict/);
  });

  test("protects handmade or ambiguous entries and limits merged sources", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    let current = "# Memory\n\n- Keep the handwritten fact.\n";
    await writeFile(path, current);
    const memory = new MemoryService({ workspaceRoot: root });
    const added = await memory.curate(digest(current), [
      { fact: "Use the next profile.", sources: Array.from({ length: 20 }, (_, index) => `session:old-${index}`) },
    ]);
    current = await readFile(path, "utf8");
    const id = current.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(id);
    const replacement = { operation: "replace", entryId: id, fact: "Use the corrected profile.", sources: ["session:new"] } as const;
    await assert.rejects(memory.curate(added.sha256, [replacement]), /Memory source limit/);
    assert.equal(await readFile(path, "utf8"), current);
    const replaced = await memory.curate(added.sha256, [{ ...replacement, replaceSources: true }]);
    const duplicateMarker = (await readFile(path, "utf8")) + `\n<!-- pSpore-memory-entry:${id} -->\n`;
    await writeFile(path, duplicateMarker);
    await assert.rejects(memory.curate(digest(duplicateMarker), [{ operation: "remove", entryId: id }]), /Memory conflict/);
    assert.equal(await readFile(path, "utf8"), duplicateMarker);
    assert.notEqual(added.sha256, replaced.sha256);
  });

  test("serializes competing changes and rejects a disk edit during budget validation", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const initial = "# Memory\n";
    await writeFile(path, initial);
    const memory = new MemoryService({ workspaceRoot: root });
    const outcomes = await Promise.allSettled([
      memory.curate(digest(initial), [{ fact: "First preference.", sources: ["session:first"] }]),
      memory.curate(digest(initial), [{ fact: "Second preference.", sources: ["session:second"] }]),
    ]);
    assert.equal(outcomes[0]?.status, "fulfilled");
    assert.equal(outcomes[1]?.status, "rejected");
    const current = await readFile(path, "utf8");
    assert.doesNotMatch(current, /Second preference/);
    const userEdit = current + "\nA concurrent editor added this.\n";
    class EditingLoader extends PinnedContextLoader {
      override async validateMemoryUpdate(current: Buffer, proposed: Buffer): Promise<void> {
        await super.validateMemoryUpdate(current, proposed);
        await writeFile(path, userEdit);
      }
    }
    const second = new MemoryService({
      workspaceRoot: root,
      pinnedContext: new EditingLoader({ workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 }),
    });
    await assert.rejects(second.curate(digest(current), [{ fact: "A new preference.", sources: ["session:third"] }]), /Memory conflict/);
    await writeFile(path, current);
    await assert.rejects(second.rememberFact("A new standalone preference.", "third"), /Memory conflict/);
    assert.equal(await readFile(path, "utf8"), userEdit);
  });

  test("checks the aggregate pin budget, permits shrinkage of old excess, and bounds unpinned memory", async () => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    await writeFile(path, "# Memory\n");
    await writeFile(join(root, "AGENTS.md"), "界".repeat(55));
    const loader = new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["AGENTS.md", "MEMORY.md"], maxPinnedTokens: 74 });
    const memory = new MemoryService({ workspaceRoot: root, pinnedContext: loader });
    const initial = await loader.load();
    await assert.rejects(memory.curate(digest("# Memory\n"), [
      { fact: "A lasting fact.", sources: ["session:here"] },
    ]), /pinned context token budget/);
    await assert.rejects(memory.rememberFact("A lasting standalone fact.", "here"), /pinned context token budget/);
    assert.equal((await loader.load()).prefixSha256, initial.prefixSha256);

    const provisional = new MemoryService({ workspaceRoot: root });
    await provisional.curate(digest("# Memory\n"), [
      { fact: "Old lengthy preference.".repeat(8), sources: ["session:old"] },
    ]);
    const large = await readFile(path, "utf8");
    const id = large.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(id);
    await assert.rejects(loader.load(), /maxPinnedTokens/);
    await assert.rejects(memory.curate(digest(large), [
      { fact: "Increase the already excessive size.", sources: ["session:new"] },
    ]), /token budget/);
    await memory.curate(digest(large), [{ operation: "remove", entryId: id }]);
    await loader.load();

    const unpinned = new MemoryService({
      workspaceRoot: root,
      pinnedContext: new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: [], maxPinnedTokens: 100, maxFileBytes: 130 }),
    });
    const current = await readFile(path, "utf8");
    await assert.rejects(unpinned.curate(digest(current), [
      { fact: "A fact well beyond the test byte quota.", sources: ["session:new"] },
    ]), /file limit/);
  });

  test("does not append through linked daily paths or overwrite linked global memory", async () => {
    const root = await workspace();
    const original = join(root, "outside.md");
    const memory = new MemoryService({
      workspaceRoot: root,
      clock: () => new Date("2026-08-09T12:00:00.000Z"),
      timeZone: "UTC",
    });
    await writeFile(original, "Original bytes.\n");
    await link(original, join(root, "MEMORY.md"));
    await assert.rejects(memory.curate(digest("Original bytes.\n"), [
      { fact: "Keep a new fact.", sources: ["session:here"] },
    ]), /unlinked file/);
    await assert.rejects(memory.rememberFact("Keep a new fact.", "here"), /unlinked file/);
    const directory = join(root, "memory", "2026", "08");
    await mkdir(directory, { recursive: true });
    await link(original, join(directory, "09.md"));
    await assert.rejects(memory.append("Remember this.", { sessionId: "main" }), /unlinked file/);
    assert.equal(await readFile(original, "utf8"), "Original bytes.\n");
  });

  test("blocks private references and uses a safe pinned view of legacy files", async (t) => {
    const root = await workspace();
    const path = join(root, "MEMORY.md");
    const credential = "ghp_demo0000000000000000000000";
    const initial = `# Memory\n\n- Use Linux.\n- Legacy fixture ${credential}\n`;
    await writeFile(path, initial);
    const loader = new PinnedContextLoader({ workspaceRoot: root, pinnedFiles: ["MEMORY.md"], maxPinnedTokens: 500 });
    const snapshot = await loader.load();
    assert.equal(snapshot.diagnostics[0]?.sha256, digest(initial));
    assert.equal(snapshot.files[0]?.content, "# Memory\n\n- Use Linux.\n");
    const memory = new MemoryService({ workspaceRoot: root, pinnedContext: loader });
    await assert.rejects(memory.curate(digest(initial), [{ fact: "New fact.", sources: [`session:${credential}`] }]),
      (error: Error) => /Sensitive/.test(error.message) && !error.message.includes(credential));
    await assert.rejects(memory.curate(digest(initial), [{ fact: "New fact.", sources: ["file:configs/.env"] }]), /Sensitive/);
    await assert.rejects(memory.curate(credential, [{ fact: "New fact.", sources: ["session:here"] }]),
      (error: Error) => /exact SHA-256/.test(error.message) && !error.message.includes(credential));
    assert.equal(await readFile(path, "utf8"), initial);

    if (process.platform === "win32") {
      t.diagnostic("Alias coverage uses a symbolic link, which may require Windows developer mode.");
      return;
    }
    const original = join(root, "linked-notes.md");
    await writeFile(original, initial);
    await rm(path);
    await symlink(original, path);
    assert.equal((await loader.load()).files[0]?.content, "# Memory\n\n- Use Linux.\n");
  });

  test("validates the compact curation tool input before any change reaches storage", async () => {
    const root = await workspace();
    const file = join(root, "MEMORY.md");
    const initial = "# Memory\n";
    await writeFile(file, initial);
    const wholeEntryInstruction = "Replace the saved profile instruction in full.";
    const curate = createMemoryTools("main", new MemoryService({ workspaceRoot: root }), () => ({
      recording: "main@user-entry", text: `Use the alpha profile. Keep reports in plain text. Use the beta profile. ${wholeEntryInstruction}`,
    }))
      .find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const call = async (params: unknown) => curate.execute("curate-test", params, undefined, undefined, {} as never);
    const expectedSha256 = digest(initial);
    const fact = { fact: "Use the alpha profile.", sources: ["session:original"] };
    const entryId = "a".repeat(64);
    const malformed = /Invalid memory_curate parameters.*expectedSha256.*1 to 50 entry objects/;
    await assert.rejects(call(null), malformed);
    await assert.rejects(call({ expectedSha256, entries: [fact, null] }), malformed);
    await assert.rejects(call({ expectedSha256, entries: [{ ...fact, operation: "unknown" }] }), malformed);
    await assert.rejects(call({ expectedSha256, entries: [{ ...fact, sources: [123] }] }), malformed);
    const untrustedKey = "demo-untrusted-extra-key";
    await assert.rejects(call({ expectedSha256, entries: [{ ...fact, [untrustedKey]: true }] }),
      (error: Error) => malformed.test(error.message) && !error.message.includes(untrustedKey));
    await assert.rejects(call({ expectedSha256, entries: [{}] }), /add requires fact/);
    await assert.rejects(call({ expectedSha256, entries: [{ ...fact, operation: "replace" }] }), /replace requires entryId/);
    await assert.rejects(call({ expectedSha256, entries: [{ operation: "replace", entryId }] }), /replace requires fact/);
    await assert.rejects(call({ expectedSha256, entries: [fact, { ...fact, operation: "remove" }] }), /entries\[1\].*remove requires entryId/);
    await assert.rejects(call({ expectedSha256, entries: [fact, { ...fact, operation: "remove", entryId }] }), /target marker does not identify/);
    assert.equal(await readFile(file, "utf8"), initial);

    const withExtras = { expectedSha256, entries: [{ ...fact, entryId: 42, replaceSources: { ignored: true } }] };
    assert.deepEqual(curate.prepareArguments?.(withExtras), { expectedSha256, entries: [fact] });
    assert.equal(withExtras.entries[0]?.entryId, 42);
    await call(withExtras);
    const added = await readFile(file, "utf8");
    const marker = added.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
    assert.ok(marker);
    await call({ expectedSha256: digest(added), entries: [{ operation: "add", entryId: marker,
      replaceSources: true, fact: "Keep reports in plain text.", sources: ["session:additional"] }] });
    const both = await readFile(file, "utf8");
    assert.match(both, /Use the alpha profile.*session:main@user-entry/);
    assert.match(both, /Keep reports in plain text.*session:main@user-entry/);
    assert.doesNotMatch(both, /session:original|session:additional/);
    const replacement = { fact: "Use the beta profile.", sources: ["run:correction"] };
    await call({
      expectedSha256: digest(both),
      entries: [{ ...replacement, operation: "replace", entryId: marker, replaceSources: true, wholeEntryInstruction }],
    });
    const corrected = await readFile(file, "utf8");
    assert.match(corrected, /Use the beta profile.*run:correction/);
    assert.doesNotMatch(corrected, /session:original/);
    await call({ expectedSha256: digest(corrected), entries: [{ operation: "remove", entryId: marker,
      fact: null, sources: [12], replaceSources: "unused" }] });
    assert.doesNotMatch(await readFile(file, "utf8"), /profile/);
  });

  test("publishes the strict source-reference contract in the model-facing tool schema", () => {
    const memory = new MemoryService({ workspaceRoot: "/workspace" });
    const curate = createMemoryTools("main", memory).find((tool) => tool.name === "memory_curate");
    assert.ok(curate);
    const contract = JSON.stringify({
      description: curate.description,
      promptGuidelines: curate.promptGuidelines,
      parameters: curate.parameters,
    });
    assert.match(contract, /runtime records the session/);
    assert.match(contract, /run:ID/);
    assert.match(contract, /file:workspace\/path\.md.*sources are declarations/);
    assert.match(contract, /\^\(\?:session\|run\|file\)/);
    assert.match(curate.description, /durable cross-session facts/);
    assert.match(curate.description, /Use memory_remember for one new fact/);
    assert.match(curate.description, /pSpore-memory-entry hash/);
    assert.match(curate.description, /merge sources by default or set replaceSources/);
    const schema = JSON.stringify(curate.parameters);
    assert.equal(schema.split('"fact":').length, 3);
    for (const name of ["sources", "entryId"]) {
      assert.equal(schema.split(`"${name}":`).length, 2);
    }
  });
});

describe("memory privacy filter", () => {
  test("handles credential labels with equivalent case, punctuation, quotes, and line endings", () => {
    const cases = [
      "Credential: imaginary-aspen-value", "'cReDeNtIaLs' = imaginary-aspen-value", '"client_credentials": "imaginary-aspen-value"',
      "“Credential” ＝ “imaginary-aspen-value”", "credential：\r  imaginary-aspen-value",
      "credentials:\u2028  imaginary-aspen-value\n  imaginary-continuation",
      "credentials = “imaginary-aspen-value\r\nimaginary-continuation”",
    ];
    for (const input of cases) {
      assert.equal(filterMemoryText(input), "");
      assert.ok(!filterMemoryText(input, { preserveLineNumbers: true }).includes("imaginary-"));
    }
    const prose = "Credential review completed. Document how credentials are handled. Keep the crate label N7.";
    assert.equal(filterMemoryText(prose), prose);
  });

  test("uses original CR and Unicode line boundaries for multiline credentials and line preservation", () => {
    const text = "Keep the opening.\rpassword =\r  synthetic-cr-value\u2028Keep this line.\u2029"
      + "-----BEGIN PRIVATE KEY-----\u0085synthetic-pem-value\u2028-----END PRIVATE KEY-----\r"
      + "Keep the ending.\r\n";
    const clean = "Keep the opening.\rKeep this line.\u2029Keep the ending.\r\n";
    assert.equal(filterMemoryText(clean), clean);
    assert.equal(filterMemoryText(text), clean);
    const masked = filterMemoryText(text, { preserveLineNumbers: true });
    assert.equal(masked, `Keep the opening.\r${MEMORY_REDACTION}\r${MEMORY_REDACTION}\u2028Keep this line.\u2029`
      + `${MEMORY_REDACTION}\u0085${MEMORY_REDACTION}\u2028${MEMORY_REDACTION}\rKeep the ending.\r\n`);
    assert.equal(splitMemoryLines(masked).length, splitMemoryLines(text).length);
  });

  test("omits common signed tokens, short passwords, inline auth, and multiline credential values before truncation", () => {
    const text = [
      "The token budget is 4,000. Keep the Basic authentication docs.",
      "Only use Linux for this workflow.",
      "password = abc",
      "api_key =",
      "  demo-first-piece",
      "  demo-second-piece",
      "cookie: |",
      "  cookie-part",
      "  another-cookie-part",
      "Authorization: Bearer demo",
      "Authorization: Bearer",
      "  demo-folded-value",
      "Connection: postgres://demo:abc@fixture.invalid/postgres",
      "ghp_demo0000000000000000000000",
      "-----BEGIN CERTIFICATE-----",
      "demo-certificate-fragment",
      "-----END CERTIFICATE-----",
      'refresh_token = "first-part',
      'second-part"',
      "A session ID is retained.",
      "",
    ].join("\r\n");
    const filtered = filterMemoryText(text);
    assert.equal(filtered, "The token budget is 4,000. Keep the Basic authentication docs.\r\nOnly use Linux for this workflow.\r\nA session ID is retained.\r\n");
    const withRows = filterMemoryText(text, { preserveLineNumbers: true });
    assert.equal(withRows.split("\r\n").length, text.split("\r\n").length);
    assert.ok(withRows.includes("[Credential-like memory omitted]"));
    assert.doesNotMatch(withRows, /demo|cookie-part|second-part/);
  });
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pspore-curate-"));
  roots.push(root);
  return root;
}

function digest(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function utf16(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
}
