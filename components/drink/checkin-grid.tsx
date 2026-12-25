"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { useDialog } from "@/components/ui/use-dialog";

export type CheckinTile = {
  id: string;
  /** Splits numbering — the check-in's position in the session. */
  order: number;
  /** Drink name (or type fallback) — shown on every tile and as the lightbox title. */
  title: string;
  /** Short "venue · time" line — shown on every tile, photo or not. */
  sub: string;
  /** Full "drink · venue · time" line — shown in the lightbox. */
  caption: string;
  /** Versioned URLs of the photo (drinkPhotoSrc), built on the server so the stored URL itself never gets here. */
  photo: { thumbSrc: string; fullSrc: string } | null;
  /** Tiny base64 blur placeholder, if the photo has one. */
  lqip: string | null;
  /** Edit link, only for the session owner. */
  editHref: string | null;
};

export function CheckinGrid({ items }: { items: CheckinTile[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  const close = useCallback(() => setOpenIndex(null), []);
  const step = useCallback(
    (delta: number) =>
      setOpenIndex((i) =>
        i === null ? i : (i + delta + items.length) % items.length
      ),
    [items.length]
  );

  if (items.length === 0) return null;

  const current = openIndex !== null ? items[openIndex] : null;

  return (
    <>
      <div className="checkin-grid">
        {items.map((item, i) => (
          <button
            key={item.id}
            type="button"
            className="grid-item"
            onClick={() => setOpenIndex(i)}
            aria-label={`View check-in: ${item.caption}`}
          >
            <span className="grid-item-badge">{item.order}</span>
            {item.photo && (
              <Image
                src={item.photo.thumbSrc}
                alt={item.caption}
                fill
                unoptimized
                style={{ objectFit: "cover" }}
                placeholder={item.lqip ? "blur" : undefined}
                blurDataURL={item.lqip ?? undefined}
              />
            )}
            <span className="grid-item-caption">
              <b>{item.title}</b>
              <span>{item.sub}</span>
            </span>
          </button>
        ))}
      </div>

      {current && <Lightbox current={current} showNav={items.length > 1} onClose={close} onStep={step} />}
    </>
  );
}

function Lightbox({
  current,
  showNav,
  onClose,
  onStep,
}: {
  current: CheckinTile;
  showNav: boolean;
  onClose: () => void;
  onStep: (delta: number) => void;
}) {
  const dialogRef = useDialog(onClose);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowLeft") onStep(-1);
      else if (e.key === "ArrowRight") onStep(1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onStep]);

  return (
    <div
      className="lightbox"
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={current.caption}
      onClick={onClose}
    >
      <button
        className="lightbox-close"
        onClick={onClose}
        aria-label="Close"
      >
        ×
      </button>
      {showNav && (
        <button
          className="lightbox-nav prev"
          onClick={(e) => {
            e.stopPropagation();
            onStep(-1);
          }}
          aria-label="Previous check-in"
        >
          ‹
        </button>
      )}
      <figure onClick={(e) => e.stopPropagation()}>
        {current.photo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={current.photo.fullSrc} alt={current.caption} />
        ) : (
          <div className="lightbox-card">
            <b>{current.title}</b>
            <span>{current.sub}</span>
          </div>
        )}
        <figcaption>
          {current.caption}
          {current.editHref && (
            <>
              {" "}
              ·{" "}
              <a
                href={current.editHref}
                onClick={(e) => e.stopPropagation()}
              >
                Edit
              </a>
            </>
          )}
        </figcaption>
      </figure>
      {showNav && (
        <button
          className="lightbox-nav next"
          onClick={(e) => {
            e.stopPropagation();
            onStep(1);
          }}
          aria-label="Next check-in"
        >
          ›
        </button>
      )}
    </div>
  );
}
