// Kept in sync with the size buttons on the storefront gang sheet PDP so a
// deep-linked ?ft= lands on one of these presets.
const PRESETS_FT = [1, 2, 5, 7, 10, 15, 20, 30, 40];

export default function SheetSizeControl({ valueFt, onChange }) {
  const isPreset = PRESETS_FT.includes(valueFt);

  return (
    <div className="gsb-sheet-size">
      <select
        className="gsb-select"
        value={isPreset ? String(valueFt) : ""}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Sheet length"
      >
        {PRESETS_FT.map((ft) => (
          <option key={ft} value={ft}>
            {ft} ft
          </option>
        ))}
      </select>
      <span className="gsb-sheet-size-suffix">ft long · 22in wide</span>
    </div>
  );
}
