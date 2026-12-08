// @vitest-environment jsdom
import {
  defineSkinContract,
  defineFormFillContract,
  defineWidgetContract,
  defineOverrideContract,
  defineAccessibilityContract,
} from "../../src/testing/index";
import { antdSkin } from "../../src/skin-antd/index";
import { contractSuite as suite } from "../support/contract-suite";
defineSkinContract(suite, antdSkin);
defineOverrideContract(suite, antdSkin);
defineAccessibilityContract(suite, antdSkin);

defineWidgetContract(suite, antdSkin);

defineFormFillContract(suite, antdSkin);
