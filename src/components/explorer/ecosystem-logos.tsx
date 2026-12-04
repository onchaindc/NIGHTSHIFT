/**
 * The ecosystem strip on the front page: every partner network, protocol and
 * provider NIGHTSHIFT rides on, arranged as one quiet horizontal band. Marks
 * are monochrome (currentColor) so they inherit the desk's ink palette in both
 * themes instead of importing a dozen brand palettes; each item names itself
 * in its title/aria-label so an icon alone never has to be recognized.
 * Official brand paths are embedded inline (simple-icons, OCC license;
 * the Telegraph mark is vector-traced from the brand's own published logo
 * asset at telegraphprotocol.com); brands without a freely licensed mark are
 * set as wordmarks in the same weight and color, the standard treatment for
 * a mixed logo cloud.
 */

const BRAND_PATHS = {
  // Telegraph's own mark — the signal chevron into the stem — traced from
  // the logo file the network itself serves at telegraphprotocol.com.
  telegraph:
    "M1.75 0L21.75 0L21.75 3.5L20.25 3.5L20.25 1.5L4.75 1.5L14.75 11.5L4.75 22L20.25 22L20.25 20.5L21.75 20.5L21.75 23.5L1.75 23.5L1.75 22L12.25 12L1.75 1.5Z",
  telegram:
    "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
  nvidia:
    "M8.948 8.798v-1.43a6.7 6.7 0 0 1 .424-.018c3.922-.124 6.493 3.374 6.493 3.374s-2.774 3.851-5.75 3.851c-.398 0-.787-.062-1.158-.185v-4.346c1.528.185 1.837.857 2.747 2.385l2.04-1.714s-1.492-1.952-4-1.952a6.016 6.016 0 0 0-.796.035m0-4.735v2.138l.424-.027c5.45-.185 9.01 4.47 9.01 4.47s-4.08 4.964-8.33 4.964c-.37 0-.733-.035-1.095-.097v1.325c.3.035.61.062.91.062 3.957 0 6.82-2.023 9.593-4.408.459.371 2.34 1.263 2.73 1.652-2.633 2.208-8.772 3.984-12.253 3.984-.335 0-.653-.018-.971-.053v1.864H24V4.063zm0 10.326v1.131c-3.657-.654-4.673-4.46-4.673-4.46s1.758-1.944 4.673-2.262v1.237H8.94c-1.528-.186-2.73 1.245-2.73 1.245s.68 2.412 2.739 3.11M2.456 10.9s2.164-3.197 6.5-3.533V6.201C4.153 6.59 0 10.653 0 10.653s2.35 6.802 8.948 7.42v-1.237c-4.84-.6-6.492-5.936-6.492-5.936z",
  bytedance:
    "M19.8772 1.4685L24 2.5326v18.9426l-4.1228 1.0563V1.4685zm-13.3481 9.428l4.115 1.0641v8.9786l-4.115 1.0642v-11.107zM0 2.572l4.115 1.0642v16.7354L0 21.428V2.572zm17.4553 5.6205v11.107l-4.1228-1.0642V9.2568l4.1228-1.0642z",
  stripe:
    "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z",
  solana:
    "m23.8764 18.0313-3.962 4.1393a.9201.9201 0 0 1-.306.2106.9407.9407 0 0 1-.367.0742H.4599a.4689.4689 0 0 1-.2522-.0733.4513.4513 0 0 1-.1696-.1962.4375.4375 0 0 1-.0314-.2545.4438.4438 0 0 1 .117-.2298l3.9649-4.1393a.92.92 0 0 1 .3052-.2102.9407.9407 0 0 1 .3658-.0746H23.54a.4692.4692 0 0 1 .2523.0734.4531.4531 0 0 1 .1697.196.438.438 0 0 1 .0313.2547.4442.4442 0 0 1-.1169.2297zm-3.962-8.3355a.9202.9202 0 0 0-.306-.2106.941.941 0 0 0-.367-.0742H.4599a.4687.4687 0 0 0-.2522.0734.4513.4513 0 0 0-.1696.1961.4376.4376 0 0 0-.0314.2546.444.444 0 0 0 .117.2297l3.9649 4.1394a.9204.9204 0 0 0 .3052.2102c.1154.049.24.0744.3658.0746H23.54a.469.469 0 0 0 .2523-.0734.453.453 0 0 0 .1697-.1961.4382.4382 0 0 0 .0313-.2546.4444.4444 0 0 0-.1169-.2297zM.46 6.7225h18.7815a.9411.9411 0 0 0 .367-.0742.9202.9202 0 0 0 .306-.2106l3.962-4.1394a.4442.4442 0 0 0 .117-.2297.4378.4378 0 0 0-.0314-.2546.453.453 0 0 0-.1697-.196.469.469 0 0 0-.2523-.0734H4.7596a.941.941 0 0 0-.3658.0745.9203.9203 0 0 0-.3052.2102L.1246 5.9687a.4438.4438 0 0 0-.1169.2295.4375.4375 0 0 0 .0312.2544.4512.4512 0 0 0 .1692.196.4689.4689 0 0 0 .2518.0739z",
  // Base: circle with the horizontal slot cut from the left edge to center —
  // the mark is two primitives, so it is drawn here rather than fetched.
  base: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM2 10.75h10v2.5H2Z",
} as const;

function Mark({ path, size = 17 }: { path: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      fillRule="evenodd"
      aria-hidden
      className="shrink-0"
    >
      <path d={path} />
    </svg>
  );
}

function Word({ children }: { children: string }) {
  return <span className="whitespace-nowrap text-[13px] font-semibold tracking-tight">{children}</span>;
}

/**
 * The band itself. Items flow in one horizontal row (flex-wrap keeps it honest
 * on narrow screens) with a shared faint ink that deepens on hover — logos are
 * presented as presence, not as buttons.
 */
export function EcosystemLogos() {
  return (
    <div className="mt-9">
      <p className="text-[10.5px] font-medium uppercase tracking-[0.16em] text-ink-faint">Integrated with</p>
      <ul className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3.5">
        <li title="Telegraph network" aria-label="Telegraph network" className="inline-flex items-center gap-1.5 text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.telegraph} size={15} />
          <Word>Telegraph</Word>
        </li>
        <li title="x402 payment protocol" aria-label="x402 payment protocol" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>x402</Word>
        </li>
        <li title="Model Context Protocol" aria-label="Model Context Protocol" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>MCP</Word>
        </li>
        <li title="Minds (Animoca Brands)" aria-label="Minds (Animoca Brands)" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>Minds</Word>
        </li>
        <li title="Virtuals Agent Commerce Protocol" aria-label="Virtuals Agent Commerce Protocol" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>Virtuals</Word>
        </li>
        <li title="Telegram" aria-label="Telegram" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.telegram} />
        </li>
        <li title="Tencent Hunyuan" aria-label="Tencent Hunyuan" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>Tencent Hunyuan</Word>
        </li>
        <li title="NVIDIA NIM" aria-label="NVIDIA NIM" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.nvidia} />
        </li>
        <li title="ByteDance Seed" aria-label="ByteDance Seed" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.bytedance} />
        </li>
        <li title="Privy" aria-label="Privy" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>Privy</Word>
        </li>
        <li title="Stripe" aria-label="Stripe" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.stripe} />
        </li>
        <li title="Solana" aria-label="Solana" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.solana} />
        </li>
        <li title="Base" aria-label="Base" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Mark path={BRAND_PATHS.base} />
        </li>
        <li title="Monad" aria-label="Monad" className="text-ink-faint transition-colors duration-200 hover:text-ink">
          <Word>Monad</Word>
        </li>
      </ul>
    </div>
  );
}
