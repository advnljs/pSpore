import { modelValidatorIdleMs, validateModel } from "./llm-model-validation.js";
if (!process.send || !process.connected)
    throw new Error("Model validator requires a parent IPC channel");
process.once("disconnect", () => process.exit(0));
// The parent usually reaps the helper first. The helper also expires if an
// idle desktop is paused and its IPC channel has not closed.
const waitForIdle = () => setTimeout(() => process.disconnect?.(), modelValidatorIdleMs + 1_000).unref();
let idle = waitForIdle();
let validating = false;
process.on("message", async (request) => {
    if (validating || !isRequest(request)) {
        process.disconnect?.();
        return;
    }
    clearTimeout(idle);
    validating = true;
    let response;
    try {
        const found = await validateModel(request);
        response = { id: request.id, ok: true, found };
    }
    catch (error) {
        response = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    finally {
        validating = false;
        idle = waitForIdle();
    }
    if (process.connected)
        process.send?.(response, error => {
            if (error && process.connected)
                process.disconnect?.();
        });
});
function isRequest(request) {
    return typeof request === "object" && request !== null &&
        "id" in request && typeof request.id === "number" && Number.isSafeInteger(request.id) &&
        "authPath" in request && typeof request.authPath === "string" &&
        "modelsPath" in request && typeof request.modelsPath === "string" &&
        "provider" in request && typeof request.provider === "string" &&
        "model" in request && typeof request.model === "string";
}
//# sourceMappingURL=llm-model-validator-child.js.map