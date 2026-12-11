SAWA CITY SYSTEM - Business Intelligence and Sales Analytics

FIRST TIME ONLY
1. MongoDB must be installed and running (Compass should connect to localhost:27017).
2. In VS Code: File > Open Folder > choose this folder (the one containing package.json).
3. Open the terminal (Ctrl + `) and run:   npm install
4. (Optional) load SAMPLE data:            npm run seed

EVERY TIME
- In VS Code terminal run:  npm start      (or press F5)
- OR double-click start.bat
Chrome opens by itself (Microsoft Edge if Chrome is not installed).

LOGINS
admin / admin123   manager / manager123   cashier / cashier123 (manager and cashier exist after npm run seed)
Change the admin password before real use. Seed data is SAMPLE data, not real supermarket data.

To stop the browser opening automatically add this line to .env:  AUTO_OPEN=false
