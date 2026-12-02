interface Props {
  value: number;
  max: number;
  onChange: (v: number) => void;
  min?: number;
  label?: string;
}

export function Stepper({ value, max, onChange, min = 1, label = 'Количество' }: Props) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" className="stepper-btn" onClick={() => onChange(value - 1)} disabled={value <= min} aria-label="Уменьшить">
        −
      </button>
      <span className="stepper-value" aria-live="polite">
        {value}
      </span>
      <button type="button" className="stepper-btn" onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="Увеличить">
        +
      </button>
    </div>
  );
}
