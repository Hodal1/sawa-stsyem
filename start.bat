@echo off
cd /d "%~dp0"
title Sawa City System - keep this window open
net start MongoDB >nul 2>&1
if not exist node_modules call npm install
npm start
pause
