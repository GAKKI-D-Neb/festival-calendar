"use client";

import { targetStyle } from "@/components/FestivalCard";

export function FestivalFilters({
  showEnded,
  setShowEnded,
  favoritesOnly,
  setFavoritesOnly,
  targets,
  selectedTargets,
  setSelectedTargets,
  selectedTypes,
  setSelectedTypes
}: {
  showEnded: boolean;
  setShowEnded: (value: boolean) => void;
  favoritesOnly: boolean;
  setFavoritesOnly: (value: boolean) => void;
  targets: string[];
  selectedTargets: string[];
  setSelectedTargets: (value: string[]) => void;
  selectedTypes: string[];
  setSelectedTypes: (value: string[]) => void;
}) {
  const festivalTypes = [
    {
      name: "公式企画",
      color: "border-pink-200 bg-pink-50 text-pink-800 dark:border-pink-800 dark:bg-pink-950/50 dark:text-pink-200"
    },
    {
      name: "誕生祭・記念日",
      color: "border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200"
    },
    {
      name: "ユーザー投稿祭",
      color: "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200"
    }
  ];

  function toggleType(type: string) {
    setSelectedTypes(
      selectedTypes.includes(type)
        ? selectedTypes.filter((item) => item !== type)
        : [...selectedTypes, type]
    );
  }

  function toggleTarget(target: string) {
    setSelectedTargets(
      selectedTargets.includes(target)
        ? selectedTargets.filter((item) => item !== target)
        : [...selectedTargets, target]
    );
  }

  return (
    <section className="festival-filters rounded-xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 p-3 shadow-sm">
      <div className="flex flex-wrap gap-x-6 gap-y-3 text-sm">
        <label className="festival-filters__option flex cursor-pointer items-center gap-2">
          <input className="festival-filters__checkbox" type="checkbox" checked={showEnded} onChange={(e) => setShowEnded(e.target.checked)} />
          終了した投稿祭も表示
        </label>
        <label className="festival-filters__option flex cursor-pointer items-center gap-2">
          <input className="festival-filters__checkbox" type="checkbox" checked={favoritesOnly} onChange={(e) => setFavoritesOnly(e.target.checked)} />
          お気に入りのみ表示
        </label>
      </div>
      <div className="festival-filters__targets mt-3 border-t border-slate-200 pt-3">
        <div className="festival-filters__heading mb-2 text-sm font-semibold text-slate-700">投稿祭の種類で絞り込む</div>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {festivalTypes.map((type) => (
            <label key={type.name} className={`festival-filters__target inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold transition ${type.color} ${selectedTypes.includes(type.name) ? "ring-2 ring-indigo-300 ring-offset-1" : "opacity-80 hover:opacity-100"}`}>
              <input className="festival-filters__checkbox" type="checkbox" checked={selectedTypes.includes(type.name)} onChange={() => toggleType(type.name)} />
              {type.name}
            </label>
          ))}
        </div>
      </div>
      {targets.length > 0 && (
        <div className="festival-filters__targets mt-3 border-t border-slate-200 pt-3">
          <div className="festival-filters__heading mb-2 text-sm font-semibold text-slate-700">対象で絞り込む</div>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {targets.map((target) => (
              <label key={target} className={`festival-filters__target inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold transition ${targetStyle(target)} ${selectedTargets.includes(target) ? "ring-2 ring-indigo-300 ring-offset-1" : "opacity-80 hover:opacity-100"}`}>
                <input
                  className="festival-filters__checkbox"
                  type="checkbox"
                  checked={selectedTargets.includes(target)}
                  onChange={() => toggleTarget(target)}
                />
                {target}
              </label>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
