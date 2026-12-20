import type { Problem } from "../protocol/generated";

// The Problem codes with which a host definitely refuses a pressed Stop:
// no attempt of that request was accepted. The client settles the Stop as
// refused and the chat words it as such only for these; any other failure
// leaves the Stop's outcome in doubt.
export const definiteStopRefusal = (code: Problem["code"]): boolean =>
  code === "refused" || code === "agreement-expired";
// The reserved id such a refusal is reported under, and recognized by.
export const stopRefusedId = "reply-stop-refused";
