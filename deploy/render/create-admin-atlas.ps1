# Mission DEPLOY-01 — création du premier administrateur dans la base MongoDB Atlas.
#
# À lancer depuis la racine du dépôt :  powershell -ExecutionPolicy Bypass -File deploy/render/create-admin-atlas.ps1
#
# L'adresse Atlas est saisie masquée et n'est écrite dans aucun fichier. backend/.env n'est pas lu
# (DOTENV_CONFIG_PATH vise un fichier vide) : la configuration locale n'interfère pas. Les autres
# secrets exigés par la validation de production ne servent pas à ce script : des valeurs
# aléatoires jetables sont générées. Les variables sont effacées à la fin, même en cas d'erreur.
$ErrorActionPreference = 'Stop'

function New-RandomSecret {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

$names = @(
  'DOTENV_CONFIG_PATH', 'NODE_ENV', 'AI_SOC_HOSTING', 'AI_SOC_TRUST_PROXY_HOPS', 'MONGODB_URI', 'MONGODB_DB',
  'FRONTEND_ORIGIN', 'SESSION_SECRET', 'SESSION_STORE_HMAC_KEY', 'AI_SOC_ML_SHARED_SECRET', 'AI_SOC_AUTH_OTP',
  'AI_SOC_OTP_HMAC_KEY', 'AI_SOC_MAIL_TRANSPORT', 'AI_SOC_BREVO_API_KEY', 'AI_SOC_SMTP_FROM'
)
$emptyEnv = New-TemporaryFile
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

try {
  $secure = Read-Host 'Adresse MongoDB Atlas (mongodb+srv://..., saisie masquée)' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $env:MONGODB_URI = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  $database = Read-Host 'Nom de la base (Entrée : ai_soc_prod)'
  $env:MONGODB_DB = if ($database) { $database } else { 'ai_soc_prod' }

  $env:DOTENV_CONFIG_PATH = $emptyEnv.FullName
  $env:NODE_ENV = 'production'
  $env:AI_SOC_HOSTING = 'render'
  $env:AI_SOC_TRUST_PROXY_HOPS = '2'
  $env:FRONTEND_ORIGIN = 'https://example.invalid'
  $env:SESSION_SECRET = New-RandomSecret
  $env:SESSION_STORE_HMAC_KEY = New-RandomSecret
  $env:AI_SOC_ML_SHARED_SECRET = New-RandomSecret
  $env:AI_SOC_AUTH_OTP = 'required'
  $env:AI_SOC_OTP_HMAC_KEY = New-RandomSecret
  $env:AI_SOC_MAIL_TRANSPORT = 'brevo'
  $env:AI_SOC_BREVO_API_KEY = New-RandomSecret
  $env:AI_SOC_SMTP_FROM = 'noreply@example.invalid'

  Push-Location (Join-Path $root 'backend')
  try {
    & npx tsx src/scripts/create-admin.ts
    if ($LASTEXITCODE -ne 0) { throw "Création de l'administrateur échouée (code $LASTEXITCODE)." }
  } finally {
    Pop-Location
  }
} finally {
  foreach ($name in $names) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
  Remove-Item -Path $emptyEnv.FullName -ErrorAction SilentlyContinue
}
