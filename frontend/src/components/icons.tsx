import type { SVGProps } from 'react';
import {
  Activity,
  ChartArea,
  ChartNoAxesColumn,
  ChartPie,
  CircleX,
  Inbox,
  Info,
  RefreshCw,
  Server,
  ServerOff,
  ShieldOff,
  ArrowLeft,
  ArrowRight,
  BrainCircuit,
  CircleCheck,
  Clock,
  Copy,
  Fingerprint,
  MessageSquare,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Network,
  Radar,
  SearchCheck,
  ShieldCheck,
  Siren,
  Trash2,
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
export function MailIcon(props: IconProps) { return <Glyph icon={Mail} {...props} />; }
export function KeyIcon(props: IconProps) { return <Glyph icon={KeyRound} {...props} />; }
export function ShowIcon(props: IconProps) { return <Glyph icon={Eye} {...props} />; }
export function DeleteIcon(props: IconProps) { return <Glyph icon={Trash2} {...props} />; }
export function CopyIcon(props: IconProps) { return <Glyph icon={Copy} {...props} />; }
export function TraceIcon(props: IconProps) { return <Glyph icon={Fingerprint} {...props} />; }
export function CommentIcon(props: IconProps) { return <Glyph icon={MessageSquare} {...props} />; }
export function HideIcon(props: IconProps) { return <Glyph icon={EyeOff} {...props} />; }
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
export function InfoIcon(props: IconProps) { return <Glyph icon={Info} {...props} />; }
export function ErrorIcon(props: IconProps) { return <Glyph icon={CircleX} {...props} />; }
export function RetryIcon(props: IconProps) { return <Glyph icon={RefreshCw} {...props} />; }
export function EmptyIcon(props: IconProps) { return <Glyph icon={Inbox} {...props} />; }
export function ForbiddenIcon(props: IconProps) { return <Glyph icon={ShieldOff} {...props} />; }
export function ServerIcon(props: IconProps) { return <Glyph icon={Server} {...props} />; }
export function ServerOffIcon(props: IconProps) { return <Glyph icon={ServerOff} {...props} />; }
export function AreaChartIcon(props: IconProps) { return <Glyph icon={ChartArea} {...props} />; }
export function BarChartIcon(props: IconProps) { return <Glyph icon={ChartNoAxesColumn} {...props} />; }
export function PieChartIcon(props: IconProps) { return <Glyph icon={ChartPie} {...props} />; }
