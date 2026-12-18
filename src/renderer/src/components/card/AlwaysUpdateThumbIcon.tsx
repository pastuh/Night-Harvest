/**
 * The Always update mark is an icon on the preview (bottom-left, the Early access badge's place), on Updates and
 * Library cards alike. The preview is aria-hidden: the card body carries the same text for screen readers.
 */
export function AlwaysUpdateThumbIcon({ hint }: { hint: string }) {
  return (
    <span className="model-badge pending-always-update-badge" title={hint}>
      <svg className="badge-ea-svg" viewBox="0 0 16 16" width="11" height="11" aria-hidden>
        <path
          d="M13.1 8.6A5.2 5.2 0 1 1 11.6 4.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M12.2 1.9v2.9H9.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}
