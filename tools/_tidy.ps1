$ErrorActionPreference = 'Continue'
$root = 'C:\Users\cs238\Documents\Desktop\stock-sim-demo'
Set-Location $root

# ---------- 0. 先备份当前可运行版本 ----------
$bk = Join-Path $root '_backup'
New-Item -ItemType Directory -Force -Path $bk | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd_HHmm'
$zip = Join-Path $bk ("guhai_{0}.zip" -f $stamp)
if (Test-Path $zip) { Remove-Item $zip -Force }
$tmp = Join-Path $env:TEMP ("guhai_pack_" + $stamp)
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
Copy-Item index.html, js, css, README.md -Destination $tmp -Recurse -Force
Compress-Archive -Path (Join-Path $tmp '*') -DestinationPath $zip -Force
Remove-Item $tmp -Recurse -Force
"BACKUP -> {0} ({1:N0} KB)" -f (Split-Path $zip -Leaf), ((Get-Item $zip).Length/1KB)

# ---------- 1. 建目录结构 ----------
foreach ($d in @('docs', 'docs\screenshots', 'docs\ui-reference', 'tools', '_backup')) {
  New-Item -ItemType Directory -Force -Path (Join-Path $root $d) | Out-Null
}

# ---------- 2. 旧备份：只留 1130_1430 ----------
Get-ChildItem $root -Directory -Filter '_backup_11*' | ForEach-Object {
  if ($_.Name -eq '_backup_1130_1430') {
    Move-Item $_.FullName (Join-Path $bk 'backup_1130_1430') -Force
    "KEEP backup_1130_1430"
  } else {
    Remove-Item $_.FullName -Recurse -Force
    "DEL  $($_.Name)"
  }
}

# ---------- 3. 根目录过时副本（index.html 实际引用 js/ 与 css/）----------
foreach ($f in @('app.js', 'app.css', 'i18n.js', 'sim.js')) {
  if (Test-Path $f) { Remove-Item $f -Force; "DEL  stale $f" }
}

# ---------- 4. 临时脚本与调试产物 ----------
foreach ($f in @('_v37.js', '_v37b.js', '_dom_save.html', 'stock-sim-demo.zip')) {
  if (Test-Path $f) { Remove-Item $f -Force; "DEL  $f" }
}
foreach ($f in @('_test.js', '_diag.js', '_keys.js', '_audit.js')) {
  if (Test-Path $f) { Move-Item $f (Join-Path $root 'tools') -Force; "MOVE tools\$f" }
}

# ---------- 5. 截图：挑 8 张进 docs，其余删 ----------
$keep = @('shot_bank11.png','shot_forum3.png','shot_news9.png','shot_earn2.png','shot_sec31.png','shot_ord2.png','shot_v23.png','shot_fix.png')
Get-ChildItem $root -File -Filter 'shot_*.png' | ForEach-Object {
  if ($keep -contains $_.Name) {
    Copy-Item $_.FullName (Join-Path $root 'docs\screenshots') -Force
    Remove-Item $_.FullName -Force
    "DOCS $($_.Name)"
  } else {
    Remove-Item $_.FullName -Force
  }
}
if (Test-Path '控股不显示bug.png') { Move-Item '控股不显示bug.png' 'docs\screenshots\bug_holdings.png' -Force; 'DOCS bug_holdings.png' }
if (Test-Path 'UI信息密度参考') { Move-Item 'UI信息密度参考' 'docs\ui-reference' -Force; 'MOVE docs\ui-reference' }

# ---------- 6. build/ 瘦身：删 electron 缓存与依赖，留打包配方 ----------
if (Test-Path 'build') {
  foreach ($p in @('build\node_modules', 'build\.cache', 'build\dist')) {
    if (Test-Path $p) {
      $mb = [math]::Round(((Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum/1MB), 0)
      Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue
      "DEL  $p ({0} MB)" -f $mb
    }
  }
  if (Test-Path 'build\package-lock.json') { Remove-Item 'build\package-lock.json' -Force; 'DEL  build\package-lock.json' }
}

# ---------- 7. 报告 ----------
"`n=== ROOT NOW ==="
Get-ChildItem $root | Sort-Object PSIsContainer -Descending | ForEach-Object {
  if ($_.PSIsContainer) { "DIR  {0}" -f $_.Name }
  else { "FILE {0,-22} {1,7}K" -f $_.Name, [math]::Round($_.Length/1KB, 0) }
}
"`nTOTAL: {0:N0} MB" -f ((Get-ChildItem $root -Recurse -File | Measure-Object Length -Sum).Sum/1MB)
