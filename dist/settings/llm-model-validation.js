export const modelValidatorIdleMs = 30_000;
export const validateModel = async ({ authPath, modelsPath, provider, model }) => {
    const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const runtime = await ModelRuntime.create({ authPath, modelsPath, refreshOnCreate: false });
    const compositionError = runtime.getError();
    if (compositionError)
        throw new Error(`Model configuration is invalid: ${compositionError}`);
    return Boolean(runtime.getModel(provider, model));
};
//# sourceMappingURL=llm-model-validation.js.map