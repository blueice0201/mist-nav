import {
  Bookmark, BookOpen, Briefcase, Cloud, Code2, Database, Folder, Gamepad2,
  Globe2, GraduationCap, Image, Lightbulb, Music, Palette, Server, Shield,
  Star, Terminal, Video, Wrench, type LucideIcon, type LucideProps,
} from "lucide-react";
import { DEFAULT_CATEGORY_ICON, type CategoryIconId } from "@/lib/category-icons";

const icons = {
  folder: Folder, globe: Globe2, star: Star, bookmark: Bookmark,
  briefcase: Briefcase, code: Code2, terminal: Terminal, palette: Palette,
  image: Image, "book-open": BookOpen, "graduation-cap": GraduationCap,
  lightbulb: Lightbulb, wrench: Wrench, server: Server, database: Database,
  cloud: Cloud, shield: Shield, music: Music, video: Video, gamepad: Gamepad2,
} satisfies Record<CategoryIconId, LucideIcon>;

export function CategoryIcon({ icon = DEFAULT_CATEGORY_ICON, ...props }: LucideProps & { icon?: CategoryIconId }) {
  const Icon = icons[icon] ?? icons[DEFAULT_CATEGORY_ICON];
  return <Icon aria-hidden="true" {...props} />;
}
