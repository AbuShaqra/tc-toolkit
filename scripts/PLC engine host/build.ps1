# Compiles plchost.exe and typesystem.dll into bin/ (git-ignored) against the TwinCAT installed on this PC.
# Needs TwinCAT 3.1.4026 XAE, a C# compiler from an XAE Shell or Visual Studio, and the .NET Framework 4.7.2 reference assemblies.
# -Engine: an engine folder (...\Components\Plc\Build_4026.x) other than the newest; give check.js the same one.
param([string]$Engine)
$ErrorActionPreference = 'Stop'
if (-not $Engine) {
    if (-not $env:TWINCAT3DIR) { throw 'TwinCAT XAE is not installed (TWINCAT3DIR is not set).' }
    $Engine = Get-ChildItem (Join-Path $env:TWINCAT3DIR 'Components\Plc') -Directory -Filter 'Build_4026.*' |
        Sort-Object { [version]($_.Name -replace '^Build_', '') } -Descending | Select-Object -First 1 -ExpandProperty FullName
    if (-not $Engine) { throw 'No TwinCAT 3.1.4026 PLC engine found.' }
}
$common = Join-Path $Engine 'Common'
$csc = @("$env:ProgramFiles\Beckhoff\TcXaeShell", "$env:ProgramFiles\Microsoft Visual Studio\*\*", "${env:ProgramFiles(x86)}\Microsoft Visual Studio\*\*") |
    ForEach-Object { Get-Item (Join-Path $_ 'MSBuild\Current\Bin\Roslyn\csc.exe') -ErrorAction SilentlyContinue } | Select-Object -First 1
if (-not $csc) { throw 'No C# compiler found (XAE Shell 64 or Visual Studio).' }
$framework = "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.7.2"
if (-not (Test-Path $framework)) { throw "The .NET Framework 4.7.2 reference assemblies are missing: $framework" }
$interop = Get-ChildItem "$env:windir\Microsoft.NET\assembly\GAC_MSIL\TCatSysManagerLib" -Recurse -Filter TCatSysManagerLib.dll | Sort-Object FullName | Select-Object -Last 1
if (-not $interop) { throw 'The TCatSysManagerLib interop assembly is missing.' }

$bin = Join-Path $PSScriptRoot 'bin'
New-Item -ItemType Directory -Force $bin | Out-Null
$src = Join-Path $PSScriptRoot 'src'
$shared = '/nologo', '/noconfig', '/nostdlib+', '/platform:x64', '/langversion:latest'

$refs = 'mscorlib', 'System', 'System.Core', 'System.Xml', 'System.Xml.Linq', 'System.Drawing', 'System.Windows.Forms' | ForEach-Object { "/r:$framework\$_.dll" }
$refs += "/r:$env:windir\Microsoft.NET\Framework64\v4.0.30319\Microsoft.Build.dll"
$refs += 'ComponentModel', 'ComponentModelWin', 'Engine', 'EngineWin', 'Objects', 'ObjectsWin', 'Compiler', 'MessageService', 'MessageStorage', 'SystemInstances',
    'OptionStorage', 'OptionStorageWin', 'Storage', 'LibManObject', 'ApplicationObject', 'DeviceObject', 'DeviceIdentification', 'TargetSettings', 'Commands',
    'Views', 'Online', 'OnlineWin', 'ProjectInfoObject', 'DataTypeObject', '+TcVsCompatibility' | ForEach-Object { "/r:$common\$_.dll" }

& $csc @shared /nowarn:1701,1702 "/out:$bin\plchost.exe" @refs (Get-ChildItem $src -Filter *.cs).FullName
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $csc @shared /target:library "/out:$bin\typesystem.dll" "/r:$framework\mscorlib.dll" "/r:$framework\System.dll" "/link:$($interop.FullName)" "$src\TypeSystem\TypeSystem.cs"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
@'
<?xml version="1.0"?>
<configuration>
  <startup useLegacyV2RuntimeActivationPolicy="true"><supportedRuntime version="v4.0" sku=".NETFramework,Version=v4.7.2"/></startup>
  <runtime><loadFromRemoteSources enabled="true"/></runtime>
</configuration>
'@ | Set-Content "$bin\plchost.exe.config" -Encoding utf8
Write-Host "Built $bin\plchost.exe for $(Split-Path $Engine -Leaf)"
