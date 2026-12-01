export interface ModelValidation {
    authPath: string;
    modelsPath: string;
    provider: string;
    model: string;
}
export type ModelValidator = (request: ModelValidation) => Promise<boolean>;
export declare const modelValidatorIdleMs = 30000;
export interface ModelValidationRequest extends ModelValidation {
    id: number;
}
export type ModelValidationResponse = {
    id: number;
    ok: true;
    found: boolean;
} | {
    id: number;
    ok: false;
    error: string;
};
export declare const validateModel: ModelValidator;
//# sourceMappingURL=llm-model-validation.d.ts.map