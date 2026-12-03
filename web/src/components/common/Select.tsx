import { Check, ChevronDown } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import styles from './Select.module.css';

export type SelectBadgeTone = 'ready' | 'pending' | 'bad' | 'neutral';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  sub?: string;
  badge?: string;
  badgeTone?: SelectBadgeTone;
}

interface SelectProps<T extends string = string> {
  value: T;
  options: SelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  label?: string;
  size?: 'md' | 'sm';
  className?: string;
  onChange: (value: T) => void;
}

export function Select<T extends string = string>({
  value,
  options,
  placeholder = '请选择',
  disabled,
  label,
  size = 'md',
  className,
  onChange,
}: SelectProps<T>) {
  const current = options.find((item) => item.value === value) || null;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={label}
          className={`${styles.trigger} ${size === 'sm' ? styles.sm : ''}${className ? ` ${className}` : ''}`}
        >
          <span className={styles.valueWrap}>
            <span className={`${styles.label}${current ? '' : ` ${styles.placeholder}`}`}>
              {current ? current.label : placeholder}
            </span>
            {current?.badge && (
              <span
                className={`${styles.badge} ${current.badgeTone ? styles[current.badgeTone] : ''}`}
              >
                {current.badge}
              </span>
            )}
          </span>
          <ChevronDown size={14} className={styles.chev} />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={styles.content}
          side="bottom"
          align="start"
          sideOffset={-1}
          collisionPadding={12}
        >
          {options.map((option) => {
            const active = option.value === value;
            return (
              <DropdownMenu.Item
                key={option.value}
                className={`${styles.item}${active ? ` ${styles.active}` : ''}`}
                onSelect={() => onChange(option.value)}
              >
                <span className={styles.itemMain}>
                  <span className={styles.itemTop}>
                    <span className={styles.itemLabel}>{option.label}</span>
                    {option.badge && (
                      <span
                        className={`${styles.badge} ${option.badgeTone ? styles[option.badgeTone] : ''}`}
                      >
                        {option.badge}
                      </span>
                    )}
                  </span>
                  {option.sub && <span className={styles.itemSub}>{option.sub}</span>}
                </span>
                {active && <Check size={13} className={styles.check} />}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
