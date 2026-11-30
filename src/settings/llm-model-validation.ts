export interface ModelValidation {
  authPath: string;
  modelsPath: string;
  provider: string;
  model: string;
}

export type ModelValidator = (request: ModelValidation) => Promise<void>;
export const modelValidatorIdleMs = 30_000;

export interface ModelValidationRequest extends ModelValidation {
  id: number;
}

export type ModelValidationResponse = { id: number; ok: true } | { id: number; ok: false; error: string };

export const validateModel: ModelValidator = async ({ authPath, modelsPath, provider, model }) => {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({ authPath, modelsPath, refreshOnCreate: false });
  if (!runtime.getModel(provider, model)) {
    throw new Error(`Model ${provider}/${model} is not built in; enable custom model and select a compatible API`);
  }
  const compositionError = runtime.getError();
  if (compositionError) throw new Error(`Model configuration is invalid: ${compositionError}`);
};
