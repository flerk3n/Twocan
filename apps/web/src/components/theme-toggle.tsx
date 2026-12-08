import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";
import { useTheme } from "@/lib/theme";

const ICONS = { system: Monitor, light: Sun, dark: Moon } as const;

export function ThemeToggle() {
  const { preference, cycle } = useTheme();
  const Icon = ICONS[preference];
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={cycle}
      aria-label={copy.theme[preference]}
      title={copy.theme[preference]}
    >
      <Icon />
    </Button>
  );
}
