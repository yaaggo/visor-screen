param([string]$Version = (Get-Content package.json -Raw | ConvertFrom-Json).version)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Versão inválida' }
$file = Get-Item -LiteralPath "release/Visor-Setup-$Version.exe"
# O CLI do Supabase interpreta 'C:' como esquema; use caminhos relativos dentro de release/ (ignorada pelo git)
$folder = New-Item -ItemType Directory -Path (Join-Path 'release' ('update-' + [guid]::NewGuid().ToString('N')))
function Publish-Object($source,$target,$mime) {
  # O CLI nao sobrescreve objetos: apaga a versao anterior do mesmo caminho (ausente = sem efeito)
  npx.cmd supabase storage rm "ss:///desktop-updates/$target" --remote=gyqnzjjvugrfpbnfjbrf --experimental --yes *> $null
  npx.cmd supabase storage cp (Resolve-Path -Relative $source) "ss:///desktop-updates/$target" --remote=gyqnzjjvugrfpbnfjbrf --experimental --content-type $mime --cache-control no-store --yes
  if ($LASTEXITCODE -ne 0) {throw "Falha ao publicar $target"}
}
# Plano gratuito = 1 GB de Storage e cada instalador tem ~116 MB: depois de trocar os manifestos, apaga as pastas de
# versoes antigas e os APKs antigos (o app so baixa o que latest.json aponta). Em 2026-12 19 versoes somaram 2,2 GB.
function Get-Versions {
  # o CLI responde JSON: {"paths":["1.16.0/", ..., "latest.json"]}
  (npx.cmd supabase storage ls 'ss:///desktop-updates/' --remote=gyqnzjjvugrfpbnfjbrf --experimental 2>$null | Out-String | ConvertFrom-Json).paths |
    ForEach-Object { $_.TrimEnd('/') } | Where-Object { $_ -match '^\d+\.\d+\.\d+$' }
}
function Remove-OldVersions($keep, [switch]$Apks) {
  $remote = @('--remote=gyqnzjjvugrfpbnfjbrf', '--experimental')
  $dirs = Get-Versions | Where-Object { $_ -notin @($keep) }
  foreach ($d in $dirs) { npx.cmd supabase storage rm -r "ss:///desktop-updates/$d" @remote --yes *> $null; Write-Host "Removida versao antiga $d" }
  if (-not $Apks) { return }
  $oldApks = (npx.cmd supabase storage ls 'ss:///desktop-updates/android/' @remote 2>$null | Out-String | ConvertFrom-Json).paths | Where-Object { $_ -match '^Visor-.+\.apk$' -and $_ -notin @($keep | ForEach-Object { "Visor-$_.apk" }) }
  if (Test-Path -LiteralPath "release/Visor-$Version.apk") { foreach ($a in $oldApks) { npx.cmd supabase storage rm "ss:///desktop-updates/android/$a" @remote --yes *> $null; Write-Host "Removido $a" } }
}
# Antes de enviar: so fica a versao no ar (a maior), entao o bucket nunca passa de 2 instaladores (~240 MB).
$live = Get-Versions | Sort-Object { [version]$_ } | Select-Object -Last 1
if ($live -and $live -ne $Version) { Remove-OldVersions @($live) }
$left = @(Get-Versions | Where-Object { $_ -ne $Version }).Count
if ($left -gt 1) { throw "Ainda ha $left versoes antigas no bucket; limpe antes de publicar (cota de 1 GB do plano gratis)" }
try {
  $stream = $file.OpenRead()
  try {
    $buffer = [byte[]]::new(24MB)
    for ($i=0; $stream.Position -lt $stream.Length; $i++) {
      $length = [int][Math]::Min($buffer.Length,$stream.Length-$stream.Position)
      $stream.ReadExactly($buffer,0,$length)
      $part = Join-Path $folder.FullName "$i.bin"
      $out = [IO.File]::Create($part)
      try {$out.Write($buffer,0,$length)} finally {$out.Dispose()}
      Publish-Object $part "$Version/$i.bin" 'application/octet-stream'
    }
  } finally {$stream.Dispose()}
  $manifest = Join-Path $folder.FullName 'latest.json'
  @{version=$Version;size=$file.Length;sha256=(Get-FileHash $file.FullName).Hash.ToLowerInvariant()} | ConvertTo-Json | Set-Content -Encoding utf8NoBOM $manifest
  Publish-Object $manifest 'latest.json' 'application/json'
  # Android: o APK inteiro (poucos MB) + android/latest.json; o app baixa, confere o SHA-256 e abre o instalador.
  $apk = Get-Item -LiteralPath "release/Visor-$Version.apk" -ErrorAction SilentlyContinue
  if ($apk) {
    Publish-Object $apk.FullName "android/Visor-$Version.apk" 'application/vnd.android.package-archive'
    $apkManifest = Join-Path $folder.FullName 'android-latest.json'
    @{version=$Version;size=$apk.Length;sha256=(Get-FileHash $apk.FullName).Hash.ToLowerInvariant()} | ConvertTo-Json | Set-Content -Encoding utf8NoBOM $apkManifest
    Publish-Object $apkManifest 'android/latest.json' 'application/json'
  } else { Write-Warning "Sem release/Visor-$Version.apk: o Android nao foi publicado" }
  Remove-OldVersions @($Version) -Apks
} finally {
  foreach ($f in $folder.GetFiles()) { $f.Delete() }
  $folder.Delete()
}
