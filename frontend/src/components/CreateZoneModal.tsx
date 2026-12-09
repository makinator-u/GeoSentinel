"use client";

import React, { useState } from "react";
import { ShieldAlert, ShieldCheck, X } from "lucide-react";
import { GeofenceType } from "@/lib/types";

interface CreateZoneModalProps {
  coordinates: [number, number][] | null;
  saving: boolean;
  onClose: () => void;
  onSave: (name: string, type: GeofenceType) => Promise<void>;
}

export default function CreateZoneModal({
  coordinates,
  saving,
  onClose,
  onSave,
}: CreateZoneModalProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState<GeofenceType>("SAFE_ZONE");
  const [error, setError] = useState<string | null>(null);

  if (!coordinates) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Please enter a zone name.");
      return;
    }
    setError(null);
    try {
      await onSave(trimmed, type);
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save geofence.");
    }
  };

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#1C1917]/35 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-2xl border border-[#E3DEC9] bg-[#FCFBF7] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#E3DEC9] px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-[#1C1917]">
              Save Drawn Geofence
            </h2>
            <p className="text-xs text-[#78716C] mt-0.5">
              {coordinates.length - 1} vertices captured &bull; Supabase PostGIS
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-[#78716C] hover:bg-[#EFECE2] hover:text-[#1C1917] transition"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label
              htmlFor="zone-name"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[#57534E] mb-1.5"
            >
              Zone Name
            </label>
            <input
              id="zone-name"
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Campus Perimeter or Restricted Dock"
              className="w-full rounded-xl border border-[#D6D0BA] bg-[#F7F5EE] px-3.5 py-2.5 text-sm text-[#1C1917] placeholder-[#A8A29E] focus:border-[#2563EB] focus:outline-none focus:ring-1 focus:ring-[#2563EB]"
            />
          </div>

          <div>
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#57534E] mb-2">
              Zone Policy Type
            </span>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setType("SAFE_ZONE")}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                  type === "SAFE_ZONE"
                    ? "border-[#16A34A] bg-[#F0FDF4] text-[#15803D]"
                    : "border-[#E3DEC9] bg-[#F7F5EE] text-[#57534E] hover:border-[#D6D0BA]"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-sm">
                  <ShieldCheck className="h-4 w-4 text-[#16A34A]" />
                  Safe Zone
                </div>
                <span className="text-[11px] opacity-85">
                  Orange alert repeating if exited
                </span>
              </button>

              <button
                type="button"
                onClick={() => setType("RESTRICTED")}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                  type === "RESTRICTED"
                    ? "border-[#DC2626] bg-[#FEF2F2] text-[#B91C1C]"
                    : "border-[#E3DEC9] bg-[#F7F5EE] text-[#57534E] hover:border-[#D6D0BA]"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-sm">
                  <ShieldAlert className="h-4 w-4 text-[#DC2626]" />
                  Restricted
                </div>
                <span className="text-[11px] opacity-85">
                  Red alarm repeating if entered
                </span>
              </button>
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-xl border border-[#D6D0BA] bg-[#F7F5EE] px-4 py-2 text-xs font-medium text-[#57534E] hover:bg-[#EFECE2] transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50 transition"
            >
              {saving ? "Saving..." : "Save Geofence"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
