@echo off
rem Lanzador del robot de subidas: «robot abrir 4», «robot estado», «robot demo»…
rem Usa el robot.toml de la carpeta donde se ejecute (o -c ruta\robot.toml).
node --disable-warning=ExperimentalWarning "%~dp0src\cli.ts" %*
