# Запускает SearXNG для Nova Search и ждёт, пока сервер ответит в формате JSON.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host 'Docker Desktop не установлен. Скачайте его: https://www.docker.com/products/docker-desktop/' -ForegroundColor Yellow
  exit 1
}
# Через cmd: иначе PowerShell 5.1 принимает сообщения docker за ошибку скрипта.
cmd /c "docker info >nul 2>&1"
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Docker Desktop не запущен. Откройте его, дождитесь надписи «Engine running» и повторите.' -ForegroundColor Yellow
  exit 1
}
if (-not (Test-Path .env)) {
  "SEARXNG_SECRET=$([guid]::NewGuid().ToString('N'))$([guid]::NewGuid().ToString('N'))" | Out-File .env -Encoding ascii
}
docker compose up -d
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host 'Жду ответа сервера…'
for ($i = 0; $i -lt 60; $i++) {
  try {
    $answer = Invoke-RestMethod 'http://127.0.0.1:8888/search?q=nova&format=json' -TimeoutSec 15
    Write-Host "Готово, результатов на пробный запрос: $(@($answer.results).Count). Адрес для Nova: http://127.0.0.1:8888" -ForegroundColor Green
    exit 0
  } catch {
    Start-Sleep -Seconds 2
  }
}
Write-Host 'Сервер запущен, но не отвечает. Посмотрите состояние: docker compose ps' -ForegroundColor Yellow
exit 1
