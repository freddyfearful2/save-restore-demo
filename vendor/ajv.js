// Thin ESM wrapper around the vendored ajv bundle so browser and Node import it the same way.
import * as mod from './ajv.bundle.mjs';
const Ajv = (mod.default && mod.default.default) || mod.default;
export default Ajv;
