// V103 (Section 153): build-time feature switches, kept together so the
// configuration profiles (WP-9: DEVELOPMENT / RENDER-SUPABASE / LOCAL-POC /
// ESA-POC) can set behaviour per environment without code changes.
// Unset means the current demo behaviour stays unchanged.
export const demoResetEnabled = process.env.NEXT_PUBLIC_CAFM_ENABLE_DEMO_RESET === "1";
// The Splat Showcase embeds external superspl.at iframes; OFF in every ESA profile.
export const splatShowcaseEnabled = process.env.NEXT_PUBLIC_CAFM_ENABLE_SPLAT !== "0";
