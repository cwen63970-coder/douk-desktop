export function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label className="option-row">
      <span className="option-text">
        <span className="option-title">{label}</span>
        {description && <span className="option-desc">{description}</span>}
      </span>
      <button
        type="button"
        className={`switch ${checked ? "on" : ""}`}
        aria-pressed={checked}
        aria-label={label}
        onClick={(e) => {
          // The row is a <label>; prevent it from re-triggering the button.
          e.preventDefault();
          onChange(!checked);
        }}
      >
        <i />
      </button>
    </label>
  );
}
