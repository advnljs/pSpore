import { type ModelValidator } from "./llm-model-validation.js";
/** Reuse the SDK import only while desktop settings are being edited. */
export declare function createProcessModelValidator(launch: {
    executable: string;
    environment?: NodeJS.ProcessEnv;
}, timing?: {
    validationMs?: number;
    idleMs?: number;
    idleClock?: () => number;
}): {
    validate: ModelValidator;
    close: () => Promise<void>;
};
//# sourceMappingURL=llm-model-validator-process.d.ts.map