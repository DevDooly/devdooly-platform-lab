import { useId, useState } from 'react';

type Props = {
  ids: string[];
  value: string;
  onSelect: (id: string) => void;
  label: string;
  allowAll?: boolean;
};

export default function SensorPicker({ ids, value, onSelect, label, allowAll }: Props) {
  const list = useId();
  const [query, setQuery] = useState(value);
  if (ids.length <= 100)
    return (
      <select aria-label={label} value={value} onChange={(e) => onSelect(e.target.value)}>
        {allowAll && <option value="">모든 센서</option>}
        {ids.map((id) => (
          <option key={id}>{id}</option>
        ))}
      </select>
    );
  // Keep the suggestion list small even when a run contains 10,000 distinct IDs.
  const choices: string[] = [];
  const match = query === value ? '' : query.trim().toLowerCase();
  for (const id of ids) {
    if (id.toLowerCase().includes(match)) choices.push(id);
    if (choices.length === 24) break;
  }
  return (
    <>
      <input
        className="sensor-id"
        list={list}
        aria-label={label}
        autoComplete="off"
        value={query}
        placeholder={allowAll ? '모든 센서' : value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const text = e.target.value;
          setQuery(text);
          if ((allowAll && !text) || ids.includes(text)) onSelect(text);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQuery(value);
          if (e.key === 'Enter' && choices.length === 1) {
            setQuery(choices[0]);
            onSelect(choices[0]);
          }
        }}
        onBlur={() => setQuery(value)}
      />
      <datalist id={list}>
        {choices.map((id) => (
          <option key={id} value={id} />
        ))}
      </datalist>
    </>
  );
}
