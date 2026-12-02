import { split_integer_groups } from "../../visualize/canvas/text";

/**
 * Renders a canonical unsigned integer string with CSS thin-gap 3-digit grouping
 * (for >= 5 digits) while keeping the underlying DOM text free of whitespace so
 * selection, copy-paste, and exact BigInt assertions remain unchanged.
 */
export function GroupedInteger({ value }: { readonly value: string }) {
  const groups = split_integer_groups(value);
  if (groups.length <= 1) {
    return <>{value}</>;
  }
  return (
    <>
      {groups.map((group, index) =>
        index === 0 ? (
          <span key={index}>{group}</span>
        ) : (
          <span key={index} className="num-group">
            {group}
          </span>
        ),
      )}
    </>
  );
}
