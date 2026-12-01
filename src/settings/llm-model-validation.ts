export interface ModelValidation {
  authPath: string;
  modelsPath: string;
  provider: string;
  model: string;
}

export type ModelValidator = (request: ModelValidation) => Promise<boolean>;
export const modelValidatorIdleMs = 30_000;

export interface ModelValidationRequest extends ModelValidation {
  id: number;
}

export type ModelValidationResponse = { id: number; ok: true; found: boolean } | { id: number; ok: false; error: string };

export const validateModel: ModelValidator = async ({ authPath, modelsPath, provider, model }) => {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({ authPath, modelsPath, refreshOnCreate: false });
  const compositionError = runtime.getError();
  if (compositionError) throw new Error(`Model configuration is invalid: ${compositionError}`);
  return Boolean(runtime.getModel(provider, model));
};
