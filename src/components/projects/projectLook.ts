import {
  Baby,
  Banknote,
  BarChart3,
  BookOpen,
  Bot,
  Boxes,
  Briefcase,
  Brush,
  Bug,
  Building2,
  Calendar,
  Camera,
  Car,
  ClipboardList,
  Cloud,
  Code,
  Coffee,
  Cpu,
  CreditCard,
  Crown,
  Database,
  Dumbbell,
  Factory,
  FileText,
  Film,
  Fingerprint,
  Flag,
  Flame,
  Folder,
  Gamepad2,
  Gift,
  GitBranch,
  Globe,
  GraduationCap,
  Handshake,
  Heart,
  House,
  IdCard,
  Landmark,
  Layers,
  Leaf,
  Library,
  Lightbulb,
  Lock,
  Mail,
  MapPin,
  Megaphone,
  MessageCircle,
  Mic,
  Monitor,
  Mountain,
  Music,
  Newspaper,
  Package,
  Palette,
  PawPrint,
  Pencil,
  Plane,
  Puzzle,
  Receipt,
  Rocket,
  Scale,
  Server,
  Shield,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Star,
  Stethoscope,
  Store,
  Target,
  Terminal,
  Trophy,
  Truck,
  Users,
  Utensils,
  Video,
  Vote,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";

/** The names are stored with each project: add new ones, but never rename or remove one. */
interface ProjectIcon {
  Icon: LucideIcon;
  /** More words that find it */
  words: string;
}

export const PROJECT_ICON_GROUPS: { label: string; icons: Record<string, ProjectIcon> }[] = [
  {
    label: "Basics",
    icons: {
      folder: { Icon: Folder, words: "files" },
      star: { Icon: Star, words: "favorite" },
      flag: { Icon: Flag, words: "goal milestone" },
      target: { Icon: Target, words: "goal focus" },
      lightbulb: { Icon: Lightbulb, words: "idea" },
      rocket: { Icon: Rocket, words: "launch startup" },
      zap: { Icon: Zap, words: "fast power electricity" },
      flame: { Icon: Flame, words: "hot fire" },
      trophy: { Icon: Trophy, words: "win contest" },
      sparkles: { Icon: Sparkles, words: "ai magic new" },
    },
  },
  {
    label: "Work",
    icons: {
      briefcase: { Icon: Briefcase, words: "job client office" },
      building: { Icon: Building2, words: "office company" },
      landmark: { Icon: Landmark, words: "government bank public" },
      handshake: { Icon: Handshake, words: "deal partner client" },
      clipboard: { Icon: ClipboardList, words: "list form survey" },
      calendar: { Icon: Calendar, words: "event schedule" },
      chart: { Icon: BarChart3, words: "report statistics data" },
      users: { Icon: Users, words: "team people hr" },
      megaphone: { Icon: Megaphone, words: "marketing campaign" },
      badge: { Icon: IdCard, words: "attendance employee identity" },
    },
  },
  {
    label: "Shops and money",
    icons: {
      store: { Icon: Store, words: "shop market" },
      cart: { Icon: ShoppingCart, words: "shop online order" },
      package: { Icon: Package, words: "product stock parcel" },
      truck: { Icon: Truck, words: "delivery logistics" },
      receipt: { Icon: Receipt, words: "invoice bill" },
      card: { Icon: CreditCard, words: "payment" },
      banknote: { Icon: Banknote, words: "money finance salary" },
      coffee: { Icon: Coffee, words: "cafe drink" },
      food: { Icon: Utensils, words: "restaurant eat kitchen" },
      gift: { Icon: Gift, words: "present promo" },
    },
  },
  {
    label: "Tech",
    icons: {
      code: { Icon: Code, words: "program develop" },
      terminal: { Icon: Terminal, words: "console script" },
      server: { Icon: Server, words: "hosting vps" },
      database: { Icon: Database, words: "data sql" },
      cloud: { Icon: Cloud, words: "hosting sync" },
      cpu: { Icon: Cpu, words: "hardware chip" },
      bot: { Icon: Bot, words: "ai robot" },
      smartphone: { Icon: Smartphone, words: "mobile app phone" },
      monitor: { Icon: Monitor, words: "desktop computer" },
      globe: { Icon: Globe, words: "website web internet" },
    },
  },
  {
    label: "Build and protect",
    icons: {
      wrench: { Icon: Wrench, words: "tool repair maintenance" },
      puzzle: { Icon: Puzzle, words: "plugin extension" },
      bug: { Icon: Bug, words: "test error" },
      branch: { Icon: GitBranch, words: "git version" },
      layers: { Icon: Layers, words: "design stack" },
      boxes: { Icon: Boxes, words: "module inventory" },
      shield: { Icon: Shield, words: "security" },
      lock: { Icon: Lock, words: "private password" },
      fingerprint: { Icon: Fingerprint, words: "signature identity" },
      factory: { Icon: Factory, words: "industry production" },
    },
  },
  {
    label: "Reading and writing",
    icons: {
      file: { Icon: FileText, words: "document letter" },
      pencil: { Icon: Pencil, words: "write draft" },
      book: { Icon: BookOpen, words: "read notes" },
      library: { Icon: Library, words: "archive books" },
      newspaper: { Icon: Newspaper, words: "news blog article" },
      graduation: { Icon: GraduationCap, words: "school course study" },
      mail: { Icon: Mail, words: "email letter" },
      message: { Icon: MessageCircle, words: "chat" },
      scale: { Icon: Scale, words: "law legal" },
      vote: { Icon: Vote, words: "election poll" },
    },
  },
  {
    label: "Creative",
    icons: {
      palette: { Icon: Palette, words: "design art color" },
      brush: { Icon: Brush, words: "paint art" },
      camera: { Icon: Camera, words: "photo" },
      film: { Icon: Film, words: "movie" },
      video: { Icon: Video, words: "record stream" },
      music: { Icon: Music, words: "song audio" },
      mic: { Icon: Mic, words: "podcast voice" },
      game: { Icon: Gamepad2, words: "play" },
      crown: { Icon: Crown, words: "premium vip" },
      heart: { Icon: Heart, words: "love wedding" },
    },
  },
  {
    label: "Life and places",
    icons: {
      home: { Icon: House, words: "house family" },
      health: { Icon: Stethoscope, words: "hospital doctor clinic" },
      dumbbell: { Icon: Dumbbell, words: "gym sport" },
      baby: { Icon: Baby, words: "child kids" },
      paw: { Icon: PawPrint, words: "pet animal" },
      plane: { Icon: Plane, words: "travel trip holiday" },
      car: { Icon: Car, words: "vehicle drive" },
      pin: { Icon: MapPin, words: "map place location" },
      leaf: { Icon: Leaf, words: "nature garden farm" },
      mountain: { Icon: Mountain, words: "outdoor hike" },
    },
  },
];

export const PROJECT_ICONS: Record<string, LucideIcon> = Object.fromEntries(
  PROJECT_ICON_GROUPS.flatMap(({ icons }) => Object.entries(icons).map(([name, { Icon }]) => [name, Icon])),
);

interface ProjectColor {
  label: string;
  /** The background of its plate */
  className: string;
  /** Where a class can't be used, such as mixed in a calendar */
  hex: string;
}

export const PROJECT_COLORS: Record<string, ProjectColor> = {
  red: { label: "Red", className: "bg-linear-to-br from-red-400 to-red-600", hex: "#ef4444" },
  orange: { label: "Orange", className: "bg-linear-to-br from-orange-300 to-orange-500", hex: "#f97316" },
  amber: { label: "Amber", className: "bg-linear-to-br from-amber-400 to-amber-600", hex: "#d97706" },
  yellow: { label: "Yellow", className: "bg-linear-to-br from-yellow-400 to-yellow-600", hex: "#ca8a04" },
  lime: { label: "Lime", className: "bg-linear-to-br from-lime-500 to-lime-700", hex: "#65a30d" },
  green: { label: "Green", className: "bg-linear-to-br from-emerald-400 to-emerald-600", hex: "#10b981" },
  teal: { label: "Teal", className: "bg-linear-to-br from-teal-400 to-teal-700", hex: "#0d9488" },
  cyan: { label: "Cyan", className: "bg-linear-to-br from-cyan-400 to-cyan-600", hex: "#0891b2" },
  sky: { label: "Sky", className: "bg-linear-to-br from-sky-400 to-sky-600", hex: "#0ea5e9" },
  blue: { label: "Blue", className: "bg-lead", hex: "#1f5bff" },
  indigo: { label: "Indigo", className: "bg-linear-to-br from-indigo-400 to-indigo-600", hex: "#6366f1" },
  purple: { label: "Purple", className: "bg-linear-to-br from-purple-400 to-purple-600", hex: "#a855f7" },
  fuchsia: { label: "Fuchsia", className: "bg-linear-to-br from-fuchsia-400 to-fuchsia-700", hex: "#c026d3" },
  pink: { label: "Pink", className: "bg-linear-to-br from-pink-400 to-pink-600", hex: "#ec4899" },
  rose: { label: "Rose", className: "bg-linear-to-br from-rose-300 to-rose-500", hex: "#fb7185" },
  brown: { label: "Brown", className: "bg-linear-to-br from-[#b98563] to-[#7c4a2d]", hex: "#92603f" },
  slate: { label: "Slate", className: "bg-linear-to-br from-slate-400 to-slate-600", hex: "#64748b" },
  graphite: { label: "Graphite", className: "bg-linear-to-br from-[#4a5674] to-[#1b2440]", hex: "#3d4863" },
};

/** Far apart from each other, so that the first projects are easy to tell apart */
const SUGGESTED = [
  "blue", "orange", "green", "pink", "purple", "teal", "amber", "red", "sky",
  "fuchsia", "lime", "indigo", "rose", "cyan", "yellow", "brown", "graphite", "slate",
];

/** The colour that the fewest projects have */
export function suggestProjectColor(projects: { color: string | null }[]): string {
  const uses = (color: string) => projects.filter((p) => p.color === color).length;
  return SUGGESTED.reduce((best, color) => (uses(color) < uses(best) ? color : best));
}
