import type { SVGProps } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BrainCircuit,
  CircleCheck,
  Clock,
  Database,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  Radar,
  SearchCheck,
  ShieldCheck,
  Siren,
  Sparkles,
  TriangleAlert,
  Upload,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';

// Icônes Lucide (SVG en ligne, empaquetées avec l'application) : aucune ressource externe,
// compatibles avec la CSP stricte du déploiement (pas de police d'icônes, pas de style en ligne).
// Toujours décoratives : le texte voisin porte le nom accessible.

type IconProps = SVGProps<SVGSVGElement>;

function Glyph({ icon: Icon, className = 'h-5 w-5', ...props }: IconProps & { icon: LucideIcon }) {
  return <Icon aria-hidden="true" className={className} focusable="false" strokeWidth={1.8} {...props} />;
}

export function ShieldIcon(props: IconProps) { return <Glyph icon={ShieldCheck} {...props} />; }
export function DashboardIcon(props: IconProps) { return <Glyph icon={LayoutDashboard} {...props} />; }
export function AlertIcon(props: IconProps) { return <Glyph icon={Siren} {...props} />; }
export function ActivityIcon(props: IconProps) { return <Glyph icon={Activity} {...props} />; }
export function SparkIcon(props: IconProps) { return <Glyph icon={BrainCircuit} {...props} />; }
export function UploadIcon(props: IconProps) { return <Glyph icon={Upload} {...props} />; }
export function UsersIcon(props: IconProps) { return <Glyph icon={Users} {...props} />; }
export function KeyIcon(props: IconProps) { return <Glyph icon={KeyRound} {...props} />; }
export function LogoutIcon(props: IconProps) { return <Glyph icon={LogOut} {...props} />; }
export function MenuIcon(props: IconProps) { return <Glyph icon={Menu} {...props} />; }
export function CloseIcon(props: IconProps) { return <Glyph icon={X} {...props} />; }
export function ArrowLeftIcon(props: IconProps) { return <Glyph icon={ArrowLeft} {...props} />; }
export function ArrowRightIcon(props: IconProps) { return <Glyph icon={ArrowRight} {...props} />; }
export function DatabaseIcon(props: IconProps) { return <Glyph icon={Database} {...props} />; }
export function NetworkIcon(props: IconProps) { return <Glyph icon={Network} {...props} />; }
export function RadarIcon(props: IconProps) { return <Glyph icon={Radar} {...props} />; }
export function WarningIcon(props: IconProps) { return <Glyph icon={TriangleAlert} {...props} />; }
export function InvestigateIcon(props: IconProps) { return <Glyph icon={SearchCheck} {...props} />; }
export function CheckIcon(props: IconProps) { return <Glyph icon={CircleCheck} {...props} />; }
export function ClockIcon(props: IconProps) { return <Glyph icon={Clock} {...props} />; }
export function SparklesIcon(props: IconProps) { return <Glyph icon={Sparkles} {...props} />; }
