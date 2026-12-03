import assert from "node:assert/strict";
import test from "node:test";
import { explainHostAccessError } from "../../src/platform/host-access-error.js";

test("identifies native permission failures without treating missing files or shell output as authority", () => {
  const native = (code: string) => Object.assign(new Error("host operation failed"), { code, syscall: "open", path: "folder/a b.txt" });
  for (const code of ["EPERM", "EACCES"]) {
    const error = native(code);
    const feedback = explainHostAccessError("read", error);
    assert.equal(feedback?.cause, error);
    assert.ok(feedback?.message.includes('open "folder/a b.txt"'));
  }
  for (const error of [native("ENOENT"), native("EBUSY"), native("EROFS"), new Error("Access denied, run sudo"),
    Object.assign(new Error("cancelled"), { code: "ABORT_ERR" }), { code: "EACCES", syscall: "open" }]) {
    assert.equal(explainHostAccessError("read", error), undefined);
  }
});
