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
  Bot,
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
  Link2,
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
  Send,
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
export function LinkIcon(props: IconProps) { return <Glyph icon={Link2} {...props} />; }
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
export function BotIcon(props: IconProps) { return <Glyph icon={Bot} {...props} />; }
export function SendIcon(props: IconProps) { return <Glyph icon={Send} {...props} />; }

/** Logo « G » officiel, en couleurs, exigé par Google sur un bouton de connexion. */
export function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} focusable="false" viewBox="0 0 48 48">
      <path d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" fill="#EA4335" />
      <path d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" fill="#4285F4" />
      <path d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" fill="#FBBC05" />
      <path d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" fill="#34A853" />
    </svg>
  );
}
