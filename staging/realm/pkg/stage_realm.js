import * as wasm from "./stage_realm_bg.wasm";
import { __wbg_set_wasm } from "./stage_realm_bg.js";

__wbg_set_wasm(wasm);
wasm.__wbindgen_start();
export {
    handle
} from "./stage_realm_bg.js";
