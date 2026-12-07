export const LOOP =
  "M2.5 21.5L4.8 19.2C5 19 5.4 18.6 5.6 18.3C5.8 18 6 17.6 6.1 17.3C6.2 16.9 6.4 16.6 6.4 16.2C6.5 15.9 6.5 15.5 6.5 15.2C6.5 14.9 6.5 14.5 6.4 14.2C6.4 13.9 6.2 13.6 6.1 13.3C6 13.1 5.8 12.8 5.7 12.6C5.5 12.4 5.3 12.2 5.1 12.1C4.9 11.9 4.7 11.8 4.5 11.7C4.3 11.7 4.1 11.6 3.9 11.6C3.7 11.6 3.5 11.7 3.3 11.7C3.1 11.8 3 11.9 2.8 12C2.7 12.2 2.6 12.3 2.5 12.5C2.5 12.7 2.4 12.9 2.4 13.1C2.4 13.3 2.5 13.5 2.5 13.7C2.6 13.9 2.7 14.1 2.9 14.3C3 14.5 3.2 14.7 3.4 14.9C3.6 15 3.9 15.2 4.1 15.3C4.4 15.4 4.7 15.6 5 15.6C5.3 15.7 5.7 15.7 6 15.7C6.3 15.7 6.7 15.7 7 15.6C7.4 15.6 7.7 15.4 8.1 15.3C8.4 15.2 8.8 15 9.1 14.8C9.4 14.6 9.8 14.2 10 14L12.3 11.7";

export const PLANE = "M21.5 2.5 10.3 7.3 14.5 9.5 16.7 13.7Z M14.5 9.5 21.5 2.5";

export function Mark({ className, loopClassName = "stroke-sky-500" }: { className?: string; loopClassName?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d={LOOP} className={loopClassName} />
      <path d={PLANE} stroke="currentColor" />
    </svg>
  );
}
