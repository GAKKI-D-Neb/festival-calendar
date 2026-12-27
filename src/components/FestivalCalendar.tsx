"use client";

import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import type { Festival } from "@/types/festival";
import { FestivalCard } from "@/components/FestivalCard";
import { getJstDateParts } from "@/lib/dateUtils";

type CalendarItem = {
  festival: Festival;
  type: "対象期間";
  start: string;
  end: string;
  color: string;
};
type Segment = CalendarItem & {
  startColumn: number;
  endColumn: number;
  startFraction: number;
  endFraction: number;
  lane: number;
};

const PALETTE = [
  "#dbeafe", "#ede9fe", "#fce7f3", "#cffafe", "#ffedd5",
  "#d1fae5", "#e0e7ff", "#ffe4e6", "#ecfccb", "#f3e8ff",
  "#e0f2fe", "#fef3c7"
];

function hashColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

function partsInJst(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"), month: get("month"), day: get("day"),
    hour: get("hour"), minute: get("minute"), second: get("second")
  };
}

function keyFromParts(p: {year:number;month:number;day:number}) {
  return `${p.year}-${String(p.month).padStart(2,"0")}-${String(p.day).padStart(2,"0")}`;
}
function keyToUtcDate(key: string): Date {
  const [y,m,d] = key.split("-").map(Number);
  return new Date(Date.UTC(y,m-1,d,12));
}
function addDays(date: Date, amount: number): Date {
  const copy = new Date(date);
  copy.setUTCDate(copy.getUTCDate() + amount);
  return copy;
}
function keyFromUtc(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,"0")}-${String(date.getUTCDate()).padStart(2,"0")}`;
}
function fractionOfDay(p: {hour:number;minute:number;second:number}) {
  return (p.hour * 3600 + p.minute * 60 + p.second) / 86400;
}

function makeSegments(items: CalendarItem[], weekKeys: string[]): Segment[] {
  const candidates = items.flatMap((item) => {
    const startParts = partsInJst(item.start);
    const endParts = partsInJst(item.end);
    if (!startParts || !endParts) return [];
    const startKey = keyFromParts(startParts);
    const endKey = keyFromParts(endParts);
    if (endKey < weekKeys[0] || startKey > weekKeys[6]) return [];

    const clippedStartKey = startKey < weekKeys[0] ? weekKeys[0] : startKey;
    const clippedEndKey = endKey > weekKeys[6] ? weekKeys[6] : endKey;
    const startColumn = weekKeys.indexOf(clippedStartKey);
    const endColumn = weekKeys.indexOf(clippedEndKey);
    const startFraction = startKey < weekKeys[0] ? 0 : fractionOfDay(startParts);
    // End timestamps are inclusive; 23:59 reaches almost the end of its day.
    const endFraction = endKey > weekKeys[6] ? 1 : Math.max(0.025, fractionOfDay(endParts));
    return [{ ...item, startColumn, endColumn, startFraction, endFraction, lane: 0 }];
  }).sort((a,b) =>
    a.startColumn + a.startFraction - (b.startColumn + b.startFraction)
    || a.endColumn + a.endFraction - (b.endColumn + b.endFraction)
  );

  const laneEnds: number[] = [];
  return candidates.map((segment) => {
    const start = segment.startColumn + segment.startFraction;
    const end = segment.endColumn + segment.endFraction;
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = end;
    return { ...segment, lane };
  });
}

export function FestivalCalendar({
  festivals,
  favoriteIds,
  onToggleFavorite,
  onYearChange,
  initialYear
}: {
  festivals: Festival[];
  favoriteIds: string[];
  onToggleFavorite: (id: string) => void;
  onYearChange?: (year: number) => void;
  initialYear?: number;
}) {
  const now = getJstDateParts(new Date());
  const [monthDate, setMonthDate] = useState(() => new Date(Date.UTC(initialYear ?? now.year, now.month - 1, 1, 12)));
  const [selected, setSelected] = useState<Festival | null>(null);
  const [overflowDay, setOverflowDay] = useState<string | null>(null);

  const year = monthDate.getUTCFullYear();
  const month = monthDate.getUTCMonth();
  const monthLabel = `${year}年${month + 1}月`;

  const weeks = useMemo(() => {
    const first = new Date(Date.UTC(year, month, 1, 12));
    const start = addDays(first, -first.getUTCDay());
    return Array.from({ length: 6 }, (_, week) =>
      Array.from({ length: 7 }, (_, day) => keyFromUtc(addDays(start, week * 7 + day)))
    );
  }, [year, month]);

  const items = useMemo<CalendarItem[]>(() => {
    // 同名・同年の重複行をまとめ、投稿期間と開催期間の和集合を描画する。
    const groups = new Map<string, { festival: Festival; intervals: Array<{ start: string; end: string }> }>();
    festivals.forEach((festival) => {
      const identity = `${festival.year}|${festival.name.trim().normalize("NFKC").toLocaleLowerCase()}`;
      const group = groups.get(identity) ?? { festival, intervals: [] };
      group.intervals.push(
        { start: festival.postingStart, end: festival.postingEnd },
        { start: festival.eventStart ?? festival.postingStart, end: festival.eventEnd ?? festival.postingEnd }
      );
      groups.set(identity, group);
    });

    const result: CalendarItem[] = [];
    groups.forEach(({ festival, intervals }) => {
      const valid = intervals
        .map((interval) => ({ ...interval, startMs: new Date(interval.start).getTime(), endMs: new Date(interval.end).getTime() }))
        .filter((interval) => Number.isFinite(interval.startMs) && Number.isFinite(interval.endMs))
        .sort((a, b) => a.startMs - b.startMs);
      const merged = valid.reduce<Array<{ start: string; end: string; startMs: number; endMs: number }>>((acc, current) => {
        const previous = acc[acc.length - 1];
        if (previous && current.startMs <= previous.endMs + 86400000) {
          if (current.endMs > previous.endMs) {
            previous.end = current.end;
            previous.endMs = current.endMs;
          }
        } else {
          acc.push({ ...current });
        }
        return acc;
      }, []);
      merged.forEach((interval) => result.push({
        festival, type: "対象期間", start: interval.start, end: interval.end, color: hashColor(festival.id)
      }));
    });
    return result;
  }, [festivals]);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.05fr)_minmax(320px,0.95fr)]">
      <section className="min-w-0 rounded-2xl border-2 border-slate-300 bg-white p-2 shadow-lg sm:p-3">
        <div className="mb-3 flex items-center justify-between gap-2">
          <button type="button"
            onClick={() => { const next = new Date(Date.UTC(year, month - 1, 1, 12)); setMonthDate(next); setSelected(null); onYearChange?.(next.getUTCFullYear()); }}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            ← 前月
          </button>
          <h2 className="text-base font-extrabold tracking-wide text-slate-800">{monthLabel}</h2>
          <button type="button"
            onClick={() => { const next = new Date(Date.UTC(year, month + 1, 1, 12)); setMonthDate(next); setSelected(null); onYearChange?.(next.getUTCFullYear()); }}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            翌月 →
          </button>
        </div>

        <div className="grid grid-cols-7 overflow-hidden rounded-t-lg border border-slate-300">
          {["日","月","火","水","木","金","土"].map((day,i) => (
            <div key={day} className={`border-r border-slate-300 bg-slate-100 py-1.5 text-center text-[11px] font-bold last:border-r-0 ${i===0?"text-rose-600":i===6?"text-blue-700":"text-slate-600"}`}>
              {day}
            </div>
          ))}
        </div>

        <div className="rounded-b-lg border-x border-b-2 border-slate-300">
          {weeks.map((weekKeys, weekIndex) => {
            const segments = makeSegments(items, weekKeys);
            const laneCount = 6;
            const hiddenByDay = new Map<string, Festival[]>();
            weekKeys.forEach((key, dayIndex) => {
              const active = segments.filter((segment) => {
                const start = segment.startColumn + segment.startFraction;
                const end = segment.endColumn + segment.endFraction;
                return start < dayIndex + 1 && end > dayIndex;
              });
              if (!active.some((segment) => segment.lane >= laneCount)) return;
              const hidden = new Map(active
                .filter((segment) => segment.lane >= laneCount - 1)
                .map((segment) => [segment.festival.id, segment.festival]));
              hiddenByDay.set(key, Array.from(hidden.values()));
            });
            const hiddenIds = new Set(Array.from(hiddenByDay.values()).flat().map((festival) => festival.id));
            return (
              <div key={weekIndex} className="relative border-b-2 border-slate-300 last:border-b-0">
                <div className="grid grid-cols-7">
                  {weekKeys.map((key, dayIndex) => {
                    const date = keyToUtcDate(key);
                    const inMonth = date.getUTCMonth() === month;
                    const isToday = key === keyFromParts(now);
                    return (
                      <div key={key} className={`h-6 border-r border-slate-300 px-1 pt-0.5 text-[10px] last:border-r-0 ${inMonth?"bg-white":"bg-slate-50 text-slate-300"} ${dayIndex===0&&inMonth?"text-rose-600":dayIndex===6&&inMonth?"text-blue-700":""}`}>
                        <span className={isToday?"inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-700 px-1 font-bold text-white":""}>
                          {date.getUTCDate()}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="relative bg-white" style={{ height: "90px", minHeight: "90px", maxHeight: "90px", backgroundImage: "linear-gradient(to right, #cbd5e1 1px, transparent 1px)", backgroundSize: "14.285714% 100%", backgroundPosition: "left top" }}>
                  {segments.filter((segment) => segment.lane < laneCount && !(segment.lane === laneCount - 1 && hiddenIds.has(segment.festival.id))).map((segment, index) => {
                    const left = ((segment.startColumn + segment.startFraction) / 7) * 100;
                    const right = ((6 - segment.endColumn + (1 - segment.endFraction)) / 7) * 100;
                    const style: CSSProperties & { "--festival-bar-color": string } = {
                      position: "absolute",
                      left: `${left}%`,
                      right: `${right}%`,
                      top: `${segment.lane * 15 + 1}px`,
                      height: "13px",
                      backgroundColor: segment.color,
                      "--festival-bar-color": segment.color
                    };
                    const isSelected = selected?.id === segment.festival.id;
                    return (
                      <button key={`${segment.festival.id}-${weekIndex}-${index}`}
                        type="button"
                        onClick={() => setSelected(segment.festival)}
                        title={`${segment.festival.name}（${segment.type}）`}
                        style={style}
                        className={`festival-calendar-bar z-10 overflow-hidden rounded-[3px] border border-slate-300/80 px-0.5 text-left text-[9px] font-bold leading-[11px] text-slate-700 shadow-sm transition hover:brightness-95 ${isSelected?"ring-2 ring-slate-700 ring-offset-1":""}`}
                      >
                        {segment.festival.name}
                      </button>
                    );
                  })}
                  <div className="absolute inset-x-0 bottom-0 z-20 grid grid-cols-7">
                    {weekKeys.map((key, dayIndex) => {
                      const hidden = hiddenByDay.get(key) ?? [];
                      if (hidden.length === 0) return <div key={key} />;
                      const isOpen = overflowDay === key;
                      const [, popupMonth, popupDay] = key.split("-").map(Number);
                      return (
                        <div key={key} className="relative min-w-0 px-0.5 pb-0.5">
                          <button type="button" aria-expanded={isOpen} aria-label={`${key}の他${hidden.length}件を表示`}
                            onClick={() => setOverflowDay(isOpen ? null : key)}
                            className="festival-calendar-overflow-button w-full truncate rounded px-0.5 text-left text-[9px] font-bold leading-3 text-blue-700 underline decoration-dotted underline-offset-2">
                            他{hidden.length}件
                          </button>
                          {isOpen && (
                            <div role="dialog" aria-label={`${popupMonth}月${popupDay}日の他の投稿祭`} className={`absolute bottom-full z-50 mb-1 w-56 max-w-[80vw] rounded-lg border border-slate-300 bg-white p-2 text-left shadow-xl ${dayIndex >= 4 ? "right-0" : "left-0"}`}>
                              <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-bold text-slate-700">
                                <span>{popupMonth}月{popupDay}日の他の投稿祭</span>
                                <button type="button" onClick={() => setOverflowDay(null)} aria-label="一覧を閉じる" className="rounded px-1 text-slate-500 hover:bg-slate-100">閉じる</button>
                              </div>
                              <ul className="max-h-[min(60vh,24rem)] space-y-0.5 overflow-y-auto">
                                {hidden.map((festival) => (
                                  <li key={festival.id}>
                                    <button type="button" onClick={() => { setSelected(festival); setOverflowDay(null); }} className="w-full rounded px-1 py-1 text-left text-[11px] text-slate-700 hover:bg-blue-50">{festival.name}</button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-slate-500">
          <span>投稿・開催期間については、必ず投稿祭のTwiPlaや公式サイトなどでご確認ください。</span>
          <span>同日に開催される投稿祭が多い場合、カレンダーにすべての投稿祭が表示されないことがあります。</span>
        </div>
      </section>

      <aside className="min-w-0 xl:sticky xl:top-4 xl:self-start">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-slate-800">選択した投稿祭</h3>
          {selected && <button type="button" onClick={() => setSelected(null)} className="text-xs text-slate-500 hover:text-slate-800">選択解除</button>}
        </div>
        {selected ? (
          <FestivalCard
            festival={selected}
            favorite={favoriteIds.includes(selected.id)}
            onToggleFavorite={() => onToggleFavorite(selected.id)}
          />
        ) : (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center text-xs leading-6 text-slate-500">
            カレンダー内の投稿祭を選択すると、ここに詳細が表示されます。
          </div>
        )}
      </aside>
    </div>
  );
}
