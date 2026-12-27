"use client";

import { useState, useEffect, useRef } from "react";
import {
  defaultSchedule,
  Schedule,
  scheduleLabel,
} from "@/lib/schedule";
import { Select } from "@/components/ui";

const DAYS_OF_WEEK = [
  { value: 0, label: "Sun" },
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
];

const WEEK_OPTIONS = [
  { value: 1, label: "1st" },
  { value: 2, label: "2nd" },
  { value: 3, label: "3rd" },
  { value: 4, label: "4th" },
  { value: 5, label: "Last" },
];

interface ScheduleEditorProps {
  value?: Schedule | null;
  onChange: (schedule: Schedule) => void;
  className?: string;
}

export function ScheduleEditor({ value, onChange, className }: ScheduleEditorProps) {
  const [type, setType] = useState<Schedule["type"]>(value?.type || "weekly");
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>(value?.daysOfWeek || [1]);
  const [interval, setInterval] = useState(value?.interval || 1);
  const [monthDays, setMonthDays] = useState<number[]>(value?.monthDays || [1]);
  const [weekOfMonth, setWeekOfMonth] = useState(value?.weekOfMonth || 1);
  const [dayOfWeek, setDayOfWeek] = useState(value?.dayOfWeek ?? 1);
  const initializedRef = useRef(false);

  // Emit a default weekly schedule once on mount when the form starts with null
  // so untouched forms never persist a null schedule.
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    if (!value) {
      onChange(defaultSchedule("weekly"));
    }
  }, [value, onChange]);

  useEffect(() => {
    if (!value) return;
    setType(value.type);
    if (value.daysOfWeek) setDaysOfWeek(value.daysOfWeek);
    if (value.interval !== undefined) setInterval(value.interval);
    if (value.monthDays) setMonthDays(value.monthDays);
    if (value.weekOfMonth !== undefined) setWeekOfMonth(value.weekOfMonth);
    if (value.dayOfWeek !== undefined) setDayOfWeek(value.dayOfWeek);
  }, [value]);

  const handleTypeChange = (nextType: Schedule["type"]) => {
    setType(nextType);
    onChange({ type: nextType, daysOfWeek, interval, monthDays, weekOfMonth, dayOfWeek });
  };

  const toggleDay = (day: number) => {
    const next = daysOfWeek.includes(day)
      ? daysOfWeek.filter((d) => d !== day)
      : [...daysOfWeek, day].sort((a, b) => a - b);
    setDaysOfWeek(next);
    onChange({ type, daysOfWeek: next, interval, monthDays, weekOfMonth, dayOfWeek });
  };

  const toggleMonthDay = (day: number) => {
    const next = monthDays.includes(day)
      ? monthDays.filter((d) => d !== day)
      : [...monthDays, day].sort((a, b) => a - b);
    setMonthDays(next);
    onChange({ type, daysOfWeek, interval, monthDays: next, weekOfMonth, dayOfWeek });
  };

  const isEveryDay = daysOfWeek.length === 7;
  const toggleEveryDay = () => {
    const next = isEveryDay ? [] : [0, 1, 2, 3, 4, 5, 6];
    setDaysOfWeek(next);
    onChange({ type, daysOfWeek: next, interval, monthDays, weekOfMonth, dayOfWeek });
  };

  return (
    <div className={`space-y-3 ${className || ""}`}>
      <div>
        <span className="block text-sm font-bold text-ink mb-1.5">Schedule Type</span>
        <div className="flex flex-wrap gap-2">
          {(["weekly", "monthly-day", "monthly-week-pattern"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={type === t}
              onClick={() => handleTypeChange(t)}
              className={`min-h-10 px-3 py-1.5 rounded-lg text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape ${
                type === t
                  ? "bg-accent text-accent-fg"
                  : "bg-white border-2 border-ink/15 hover:border-grape/40 text-ink"
              }`}
            >
              {t === "weekly" ? "Weekly" : t === "monthly-day" ? "Day of Month" : "Week Pattern"}
            </button>
          ))}
        </div>
      </div>

      <p className="text-sm text-ink-muted italic">
        {scheduleLabel({ type, daysOfWeek, interval, monthDays, weekOfMonth, dayOfWeek })}
      </p>

      {type === "weekly" && (
        <div className="space-y-3">
          <div>
            <span className="block text-sm font-bold text-ink mb-1.5">Days of Week</span>
            <div className="flex flex-wrap gap-1.5">
              {DAYS_OF_WEEK.map((day) => {
                const selected = daysOfWeek.includes(day.value);
                return (
                  <button
                    key={day.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleDay(day.value)}
                    className={`min-h-9 px-3 py-1.5 rounded-lg text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape ${
                      selected
                        ? "bg-grape text-white"
                        : "bg-white border-2 border-ink/15 hover:border-grape/40 text-ink"
                    }`}
                  >
                    {day.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              aria-pressed={isEveryDay}
              onClick={toggleEveryDay}
              className={`mt-2 min-h-9 px-3 py-1.5 rounded-lg text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape ${
                isEveryDay
                  ? "bg-grape text-white"
                  : "bg-white border-2 border-ink/15 hover:border-grape/40 text-ink"
              }`}
            >
              Every Day
            </button>
          </div>
          <div>
            <label htmlFor="weekly-interval" className="block text-sm font-bold text-ink mb-1">
              Every
            </label>
            <Select
              id="weekly-interval"
              value={interval}
              onChange={(e) => {
                const v = Number(e.target.value);
                setInterval(v);
                onChange({ type, daysOfWeek, interval: v, monthDays, weekOfMonth, dayOfWeek });
              }}
              className="w-auto"
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "week" : `${n} weeks`}
                </option>
              ))}
            </Select>
          </div>
        </div>
      )}

      {type === "monthly-day" && (
        <div className="space-y-3">
          <div>
            <span className="block text-sm font-bold text-ink mb-1.5">Days of Month</span>
            <div className="flex flex-wrap gap-1.5">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
                const selected = monthDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleMonthDay(day)}
                    className={`size-9 rounded-lg text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grape ${
                      selected
                        ? "bg-grape text-white"
                        : "bg-white border-2 border-ink/15 hover:border-grape/40 text-ink"
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label htmlFor="monthly-interval" className="block text-sm font-bold text-ink mb-1">
              Every
            </label>
            <Select
              id="monthly-interval"
              value={interval}
              onChange={(e) => {
                const v = Number(e.target.value);
                setInterval(v);
                onChange({ type, daysOfWeek, interval: v, monthDays, weekOfMonth, dayOfWeek });
              }}
              className="w-auto"
            >
              {[1, 2, 3, 4, 6].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "month" : `${n} months`}
                </option>
              ))}
            </Select>
          </div>
        </div>
      )}

      {type === "monthly-week-pattern" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3 items-end">
            <div>
              <label htmlFor="wp-week" className="block text-sm font-bold text-ink mb-1">Week</label>
              <Select
                id="wp-week"
                value={weekOfMonth}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setWeekOfMonth(v);
                  onChange({ type, daysOfWeek, interval, monthDays, weekOfMonth: v, dayOfWeek });
                }}
                className="w-auto"
              >
                {WEEK_OPTIONS.map((w) => (
                  <option key={w.value} value={w.value}>{w.label}</option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="wp-day" className="block text-sm font-bold text-ink mb-1">Day</label>
              <Select
                id="wp-day"
                value={dayOfWeek}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setDayOfWeek(v);
                  onChange({ type, daysOfWeek, interval, monthDays, weekOfMonth, dayOfWeek: v });
                }}
                className="w-auto"
              >
                {DAYS_OF_WEEK.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </Select>
            </div>
          </div>
          <div>
            <label htmlFor="wp-interval" className="block text-sm font-bold text-ink mb-1">
              Every
            </label>
            <Select
              id="wp-interval"
              value={interval}
              onChange={(e) => {
                const v = Number(e.target.value);
                setInterval(v);
                onChange({ type, daysOfWeek, interval: v, monthDays, weekOfMonth, dayOfWeek });
              }}
              className="w-auto"
            >
              {[1, 2, 3, 4, 6].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "month" : `${n} months`}
                </option>
              ))}
            </Select>
          </div>
        </div>
      )}
    </div>
  );
}
