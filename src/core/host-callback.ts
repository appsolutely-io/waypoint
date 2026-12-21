export const FORM_SESSION_RECEIVE_CALLBACK: string = "formSession.receive";
export const PLATFORM_CLOCK_NOW_CALLBACK: string = "platform.clock.now";
export const PLATFORM_IDS_CALLBACK: string = "platform.ids";
export const PLATFORM_ONLINE_CALLBACK: string = "platform.online";
export const PLATFORM_VISIBILITY_CALLBACK: string = "platform.visibility";
export const STORAGE_GET_CALLBACK: string = "storage.get";
export const TRANSPORT_NEGOTIATE_CALLBACK: string = "transport.negotiate";
export const TRANSPORT_SEND_CALLBACK: string = "transport.send";

export function reportHostError(callback: string, error: unknown): void {
  try {
    console.error?.(`Waypoint ${callback} failed`, error);
  } catch {
    // A broken diagnostic sink must not replace the application's error.
  }
}
