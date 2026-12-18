import { useRef, useState } from "react";
import { Image as ImageIcon, Monitor, Moon, RotateCcw, Sun, Trash2, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_PANEL_SETTINGS,
  type PanelHeadingMode,
  type PanelSettings,
  type ThemeMode,
} from "@/lib/settings";
import { cn } from "@/lib/utils";

const HEADING_OPTIONS: Array<{ value: PanelHeadingMode; label: string }> = [
  { value: "none", label: "None" },
  { value: "text", label: "Text" },
  { value: "image", label: "Image" },
];

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; Icon: typeof Sun }> = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
];

const MAX_IMAGE_BYTES = 1_500_000;

export function SettingsPanel({
  settings,
  onChange,
  saving = false,
  saveError = null,
}: {
  settings: PanelSettings;
  onChange: (patch: Partial<PanelSettings>) => void;
  saving?: boolean;
  saveError?: string | null;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleImageUpload = (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    if (!file.type.startsWith("image/")) {
      setUploadError("Please select an image file (PNG, JPG, SVG, WebP, etc.).");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setUploadError("Image is too large (max 1.5 MB).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onChange({ headingMode: "image", headingImage: reader.result });
      }
    };
    reader.onerror = () => setUploadError("Could not read the selected image file.");
    reader.readAsDataURL(file);
  };

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-5 pb-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Customize panel appearance and server-wide branding.
          </p>
        </div>
        {saving && (
          <span className="text-xs text-muted-foreground" aria-live="polite">
            Saving…
          </span>
        )}
      </div>

      {saveError && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
        >
          Could not save settings to server: {saveError}
        </p>
      )}

      {/* Theme */}
      <Card>
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-foreground">Theme</div>
              <p className="text-xs text-muted-foreground">
                Switch between light mode, dark mode, or follow your system preference. Saved in this browser.
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label="Theme"
              className="inline-grid w-full grid-cols-3 rounded-lg border border-border bg-muted p-1 sm:w-auto"
            >
              {THEME_OPTIONS.map(({ value, label, Icon }) => {
                const active = settings.theme === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => onChange({ theme: value })}
                    className={cn(
                      "inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      active
                        ? "border border-border bg-card text-foreground shadow-sm"
                        : "border border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" />
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Panel Heading */}
      <Card>
        <CardContent className="space-y-5 p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-foreground">Panel Heading</div>
              <p className="text-xs text-muted-foreground">
                Controls the branding shown at the top of the sidebar. Saved on the server.
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label="Panel Heading"
              className="inline-grid w-full grid-cols-3 rounded-lg border border-border bg-muted p-1 sm:w-auto"
            >
              {HEADING_OPTIONS.map((opt) => {
                const active = settings.headingMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setUploadError(null);
                      onChange({ headingMode: opt.value });
                    }}
                    className={cn(
                      "rounded-md px-4 py-1.5 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      active
                        ? "border border-border bg-card text-foreground shadow-sm"
                        : "border border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {settings.headingMode === "none" && (
            <p className="rounded-lg border border-dashed bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
              The heading at the top of the sidebar is hidden.
            </p>
          )}

          {settings.headingMode === "text" && (
            <div className="space-y-2 border-t pt-4">
              <label htmlFor="panel-heading-text" className="text-xs font-medium text-foreground">
                Heading text
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="panel-heading-text"
                  value={settings.headingText}
                  onChange={(e) => onChange({ headingText: e.target.value })}
                  placeholder={DEFAULT_PANEL_SETTINGS.headingText}
                  className="max-w-sm"
                />
                {settings.headingText !== DEFAULT_PANEL_SETTINGS.headingText && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onChange({ headingText: DEFAULT_PANEL_SETTINGS.headingText })}
                  >
                    <RotateCcw className="size-3.5" /> Reset
                  </Button>
                )}
              </div>
            </div>
          )}

          {settings.headingMode === "image" && (
            <div className="space-y-3 border-t pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    handleImageUpload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="size-3.5" /> Upload image
                </Button>
                {settings.headingImage && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onChange({ headingImage: "" })}
                  >
                    <Trash2 className="size-3.5" /> Remove
                  </Button>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="panel-heading-image-url"
                  className="text-xs font-medium text-foreground"
                >
                  Or image URL
                </label>
                <Input
                  id="panel-heading-image-url"
                  value={settings.headingImage.startsWith("data:") ? "" : settings.headingImage}
                  onChange={(e) => {
                    setUploadError(null);
                    onChange({ headingImage: e.target.value });
                  }}
                  placeholder="https://example.com/logo.png"
                  className="max-w-md font-mono text-xs"
                />
              </div>

              {uploadError && (
                <p role="alert" className="text-xs text-destructive">
                  {uploadError}
                </p>
              )}

              <div className="flex min-h-[64px] max-w-xs items-center justify-center rounded-lg border border-dashed bg-muted/50 p-3">
                {settings.headingImage ? (
                  <img
                    src={settings.headingImage}
                    alt="Panel heading preview"
                    className="max-h-12 max-w-full object-contain"
                  />
                ) : (
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <ImageIcon className="size-4" /> No image selected
                  </span>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
