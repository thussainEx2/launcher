const express = require("express");
const fs = require("fs");
const fsExtra = require("fs-extra");
const path = require("path");
const multer = require("multer");
const { spawn, exec } = require("child_process");
const WebSocket = require("ws");
const util = require('util');
const execShell = util.promisify(exec);

const app = express();
const CONFIG_PATH = path.join(process.cwd(), "config.json");
const IP_CONFIG_PATH = path.join(process.cwd(), "ip-config.json");
const RUNNING_INSTANCES_PATH = path.join(process.cwd(), "running-instances.json");
const IMAGES_DIR = path.join(process.cwd(), "images");
const MAX_INSTANCES = 2;

// Read IP configuration
let ipConfig = { ip: "localhost", port: 3000 };
try {
  if (fs.existsSync(IP_CONFIG_PATH)) {
    ipConfig = JSON.parse(fs.readFileSync(IP_CONFIG_PATH, "utf8"));
    console.log(`Loaded IP config: ${ipConfig.ip}:${ipConfig.port}`);
  } else {
    console.warn("ip-config.json not found, using localhost:3000");
  }
} catch (err) {
  console.error("Error reading ip-config.json:", err.message);
}

// Middleware
app.use(express.json());
app.use(express.static("public", {
  setHeaders: (res, path) => {
    if (path.endsWith(".js")) {
      res.set("Content-Type", "application/javascript");
      console.log(`Serving ${path} with Content-Type: application/javascript`);
    }
  }
}));
app.use("/images", express.static(IMAGES_DIR));

// Setup multer for image upload
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, IMAGES_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = req.body.name || "unnamed";
    cb(null, `${name}${ext}`);
  },
});
const upload = multer({ storage });

// Track running instances and clients
let runningInstances = {}; // key: project name, value: { process, signalingProc, port, sport, sfport }
let clients = []; // { ws }

// File-based running instances
function readRunningInstances() {
  try {
    if (!fs.existsSync(RUNNING_INSTANCES_PATH)) {
      fs.writeFileSync(RUNNING_INSTANCES_PATH, JSON.stringify({}), "utf8");
      return {};
    }
    return JSON.parse(fs.readFileSync(RUNNING_INSTANCES_PATH, "utf8"));
  } catch (err) {
    console.error("Error reading running-instances.json:", err.message);
    return {};
  }
}
//Execute Batch File

function runBatchFile(webServersPath) {
  return new Promise((resolve, reject) => {
    const batFile = path.join(webServersPath, "get_ps_servers.bat");

    // Read and replace the target line
    let fileContent = fs.readFileSync(batFile, "utf8");
    const searchLine = `tar -xmf ps-infra.zip || echo bad archive, contents: && type ps-infra.zip && exit 0`;
    const replaceLine = `powershell -Command "try { Expand-Archive -Path 'ps-infra.zip' -DestinationPath '.' -Force } catch { Write-Output 'bad archive' }"`;

    if (fileContent.includes(searchLine)) {
      fileContent = fileContent.replace(searchLine, replaceLine);
      fs.writeFileSync(batFile, fileContent, "utf8");
      console.log("✅ Batch file updated successfully.");
    } else {
      console.warn("⚠ Target line not found in batch file. Skipping update.");
    }

    // Run the updated batch file
    const cmd = spawn(batFile, [], {
      cwd: webServersPath,
      shell: true, 
      windowsHide: false,
      stdio: "inherit",
    });

    cmd.on("error", (err) => reject(err));

    cmd.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Batch file exited with code ${code}`));
      }
    });
  });
}

//Delete Files and Folders for New Copied Duplicate Project
async function cleanupWebServersFolder(destDir, projectName) {
  const webServersPath = path.join(
    destDir,
    projectName,
    "Samples",
    "PixelStreaming",
    "WebServers"
  );

  const keepFolders = [
    "Common",
    "Frontend",
    "Matchmaker",
    "SFU",
    "Signalling",
    "SignallingWebServer"
  ];
  const keepFiles = ["get_ps_servers.bat"];

  if (!fs.existsSync(webServersPath)) {
    console.warn(`WebServers path not found: ${webServersPath}`);
    return;
  }

  //const items = await fs.promises.readdir(webServersPath, { withFileTypes: true });

  const items = await fsExtra.readdir(webServersPath, { withFileTypes: true });
  console.log(items);
  for (const item of items) {
    const fullPath = path.join(webServersPath, item.name);

    if (item.isDirectory() && !keepFolders.includes(item.name)) {
      await fsExtra.remove(fullPath);
      //await fs.promises.rm(fullPath, { recursive: true, force: true });
      console.log(`Deleted folder: ${item.name}`);
    } else if (item.isFile() && !keepFiles.includes(item.name)) {
      //await fs.promises.rm(fullPath, { force: true });
      await fsExtra.remove(fullPath);
      console.log(`Deleted file: ${item.name}`);
    }
  }

  // Run the batch file
  if (!fs.existsSync(webServersPath)) {
      console.warn("WebServers path does not exist:", webServersPath);
    } else {
      console.log("Running batch file...");
      try{
          await runBatchFile(webServersPath);
      }catch(err){
          console.error(`Error1`, err.message);
      }
      
      console.log("Batch file finished successfully.");
    }
}

async function copyFolder(srcDir, destDir) {
  await fsExtra.copy(srcDir, destDir, { recursive: true, dereference: true });
}

//Copy the Project to a New Copy Folder for Duplicate Projects

app.post("/api/projects/duplicate", async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) {
      return res.status(400).json({ error: "Missing project name" });
    }

    const projects = readConfig();
    const project = projects.find(p => p.name === name && p.project_type === "local");
    if (!project) {
      return res.status(404).json({ error: "Project not found" });
    }

    // Determine new folder and name
    const srcDir = path.dirname(project.exec);
    const destDir = `${srcDir}-Copy`;
    const newName = `${name}-Copy`;

    // Ensure dest folder doesn't already exist
    if (!fs.existsSync(destDir)) {
      //return res.status(400).json({ error: "Duplicate folder already exists" });
      // Copy project folder
      await copyFolder(srcDir, destDir);
    }

    await cleanupWebServersFolder(destDir, project.name);

    // Find max ports
    const maxPort = Math.max(...projects.map(p => p.port || 8100), 8100);
    const maxSport = Math.max(...projects.map(p => p.sport || 8888), 8888);
    const maxSfport = Math.max(...projects.map(p => p.sfport || 8690), 8690);

    const newPort = maxPort + 1;
    const newSport = maxSport + 1;
    const newSfport = maxSfport + 1;

    // Create new config entry
    const newProject = {
      ...project,
      name: newName,
      exec: project.exec.replace(srcDir, destDir),
      image: project.image, // reuse same image
      port: newPort,
      sport: newSport,
      sfport: newSfport,
      parent: name
    };
    projects.push(newProject);
    writeConfig(projects);

    // Update Signaling server config in duplicate folder
    try {
      const exeName = path.basename(project.exec, ".exe");
      const signalingConfigPath = path.join(
        destDir,
        exeName,
        "Samples",
        "PixelStreaming",
        "WebServers",
        "SignallingWebServer",
        "config.json"
      );

      if (fs.existsSync(signalingConfigPath)) {
        let signalingConfig = JSON.parse(fs.readFileSync(signalingConfigPath, "utf8"));
        signalingConfig.streamer_port = String(newSport);
        signalingConfig.player_port = String(newPort);
        signalingConfig.sfu_port = String(newSfport);
        fs.writeFileSync(signalingConfigPath, JSON.stringify(signalingConfig, null, 2), "utf8");
        console.log(`Updated signaling config for duplicate ${newName}`);
      } else {
        console.warn(`Signaling server config.json not found for ${newName}`);
      }
    } catch (err) {
      console.error(`Failed to update signaling server config for duplicate ${newName}:`, err.message);
    }

    res.json({ success: true, newProject });

  } catch (err) {
    console.error("Error duplicating project:", err);
    res.status(500).json({ error: err.message });
  }
});


//Delete existing project
app.delete("/api/delete/:type/:name", async (req, res) => {
  const name = req.params.name;
  const projectType = req.params.type; // "local" or "cloud"

  let projects = readConfig();
  let runningInstances = readRunningInstances();

  try {
    // Find the project by name + type
    const targetProject = projects.find(
      (p) => p.name === name && p.project_type === projectType
    );

    if (!targetProject) {
      return res.status(404).json({ error: `Project ${name} (${projectType}) not found` });
    }

    // LOCAL projects → stop processes and remove -Copy if present
    if (projectType === "local") {
      const copyName = `${name}-Copy`;
      const copyProject = projects.find((p) => p.name === copyName);

      const isRunning = (pid) => {
        try {
          process.kill(pid, 0); // just check
          return true;
        } catch (e) {
          return e.code !== "ESRCH";
        }
      };

      if (runningInstances[name]) {
        if (isRunning(runningInstances[name].exePID)) {
          process.kill(runningInstances[name].exePID);
        }
        if (isRunning(runningInstances[name].unrealProcess)) {
          process.kill(runningInstances[name].unrealProcess);
        }
        delete runningInstances[name];
        writeRunningInstances(runningInstances);
      }

      // Remove project + optional copy
      projects = projects.filter(
        (p) => !(p.name === name && p.project_type === "local")
      );
      if (copyProject) {
        projects = projects.filter((p) => p.name !== copyName);
      }

      // Delete image file
      const imagePath = path.join(IMAGES_DIR, `${name}.jpg`);
      if (fs.existsSync(imagePath)) {
        fs.unlinkSync(imagePath);
      }
    }

    // CLOUD projects → just remove from config + image
    if (projectType === "cloud") {
      projects = projects.filter(
        (p) => !(p.name === name && p.project_type === "cloud")
      );

      const imagePath = path.join(IMAGES_DIR, `${name}.jpg`);
      if (fs.existsSync(imagePath)) {
        fs.unlinkSync(imagePath);
      }
    }

    // Save updated config.json
    writeConfig(projects);

    res.json({ success: true });
  } catch (err) {
    console.error(`Failed to delete project ${name} (${projectType}):`, err.message);
    res.status(500).json({ error: `Failed to delete project ${name} (${projectType}): ${err.message}` });
  }
});


//Close all running instances....
app.post("/api/close-all-instances", async (req, res) => {
  console.log("API /api/close-all-instances called");

  try {
    let runningInstances = null;
    try {
      runningInstances = readRunningInstances();
      console.log("Loaded running instances:", runningInstances);
    } catch (readErr) {
      console.error("Error reading runningInstances:", readErr);
      throw new Error("Could not read running instances data");
    }

    const projectNames = Object.keys(runningInstances);
    console.log("Found projects running:", projectNames);

    if (projectNames.length === 0) {
      console.log("No running instances to close");
      return res.json({ success: true, message: "No running instances" });
    }

    const isRunning = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e.code !== "ESRCH";
      }
    };

    for (const name of projectNames) {
      const instance = runningInstances[name];
      console.log(`Closing instance ${name}`, instance);

      if (instance.unrealProcess && isRunning(instance.unrealProcess)) {
        try {
          process.kill(instance.unrealProcess);
          console.log(`Killed unrealProcess PID ${instance.unrealProcess} for ${name}`);
        } catch (err) {
          console.error(`Failed to kill unrealProcess PID ${instance.unrealProcess} for ${name}:`, err);
        }
      }

      if (instance.signalingProc && isRunning(instance.signalingProc)) {
        try {
          process.kill(instance.signalingProc);
          console.log(`Killed signalingProc PID ${instance.signalingProc} for ${name}`);
        } catch (err) {
          console.error(`Failed to kill signalingProc PID ${instance.signalingProc} for ${name}:`, err);
        }
      }

      if (instance.exePID && isRunning(instance.exePID)) {
        try {
          process.kill(instance.exePID);
          console.log(`Killed exePID PID ${instance.exePID} for ${name}`);
        } catch (err) {
          console.error(`Failed to kill exePID PID ${instance.exePID} for ${name}:`, err);
        }
      }
    }

    try {
      if(runningInstances){
        runningInstances = {};
        writeRunningInstances(runningInstances);
        console.log("Cleared runningInstances file successfully");
      }
    } catch (writeErr) {
      console.error("Error writing runningInstances file:", writeErr);
      throw new Error("Failed to update running instances data");
    }

    console.log("All running instances closed");
    return res.json({ success: true, message: "All running instances closed" });

  } catch (err) {
    console.error("Caught error in /api/close-all-instances:", err);
    return res.status(500).json({ error: `Failed to close all instances: ${err.message}` });
  }
});



function MargeInstances(instances){
  const alreadyRunningInstances = readRunningInstances();
    
    // Loop through the new instances to merge them
    for (const [name, instance] of Object.entries(instances)) {
      // If the name exists already, we can merge the properties
      if (alreadyRunningInstances[name]) {
        alreadyRunningInstances[name] = {
          ...alreadyRunningInstances[name], 
          unrealProcess: instance.process,// Keep existing properties
          signalingProc: instance.signalingProc, // Update only the signalingProc
          exePID: instance.exePID,
          port: instance.port, // Update port
          sport: instance.sport, // Update sport
          sfport: instance.sfport // Update sfport
        };
      } else {
        // If the name doesn't exist, simply add the new instance with signalingProc
        alreadyRunningInstances[name] = {
          unrealProcess: instance.process,
          signalingProc: instance.signalingProc,
          exePID: instance.exePID,
          port: instance.port,
          sport: instance.sport,
          sfport: instance.sfport
        };
      }
    }
    return alreadyRunningInstances;
}

function writeRunningInstances(instances) {
  try {
    fs.writeFileSync(RUNNING_INSTANCES_PATH, JSON.stringify(instances, null, 2), "utf8");
    console.log("Updated running-instances.json");
  } catch (err) {
    console.error("Error writing to running-instances.json:", err.message);
  }
}

function deleteRunningInstance(projectName) {
  try {
    let runningInstances = readRunningInstances();
    delete runningInstances[projectName];
    writeRunningInstances(runningInstances);
    console.log(`Deleted ${projectName} from running-instances.json`);
  } catch (err) {
    console.error(`Error deleting ${projectName} from running-instances.json:`, err.message);
  }
}

function readConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return [];
  return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
}

function writeConfig(data) {
  try {
    console.log(process.cwd());
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(data, null, 2), "utf8");
    console.log("Config written successfully");
  } catch (err) {
    console.error("Error writing config.json:", err.message);
  }
}

// Serve launcher
app.get("/", (req, res) => res.sendFile(path.join(process.cwd(), "public", "index.html")));

// Serve add-project page
app.get("/add-project", (req, res) => res.sendFile(path.join(process.cwd(), "public", "add-project.html")));

// API: Get IP config
app.get("/api/ip-config", (req, res) => res.json(ipConfig));

// API: Get all projects
app.get("/api/projects", (req, res) => res.json(readConfig()));

// API: Add project
app.post("/api/projects", upload.single("image"), async (req, res) => {
  const projects = readConfig();
  let { name, exec , project_type} = req.body; // make exec 'let' so we can reassign
  const fileExt = path.extname(req.file.filename);
  const imagePath = `/images/${name}${fileExt}`;
  const port = 8100 + projects.length;
  const sport = 8888 + projects.length;
  const sfport = 8690 + projects.length;
  exec = exec.replace(/\\/g, "/");

  const execDir = path.dirname(exec);
  const exeName = path.basename(exec, ".exe");

  if (!name || !exec || !imagePath) {
    return res.status(400).json({ error: "Missing name, exec path or image path." });
  }

  projects.push({ name, exec, project_type, image: imagePath, port, sport, sfport });
  writeConfig(projects);

  const webServersPath = path.join(execDir, exeName, "Samples", "PixelStreaming", "WebServers");

  // Run the batch file 

  if (!fs.existsSync(webServersPath)) {
    console.warn("WebServers path does not exist:", webServersPath);
  } else {
    console.log("Running batch file...");
    try{
      await runBatchFile(webServersPath);
    }catch(err){
      console.error("Error 2" + err.message);
    }
    
    console.log("Batch file finished successfully.");
  }

  try {
    // 1️⃣ Update signaling config.json
    const signalingConfigPath = path.join(
      execDir,
      exeName,
      "Samples",
      "PixelStreaming",
      "WebServers",
      "SignallingWebServer",
      "config.json"
    );

    if (fs.existsSync(signalingConfigPath)) {
      let signalingConfig = JSON.parse(fs.readFileSync(signalingConfigPath, "utf8"));
      signalingConfig.streamer_port = String(sport);
      signalingConfig.player_port = String(port);
      signalingConfig.sfu_port = String(sfport);
      fs.writeFileSync(signalingConfigPath, JSON.stringify(signalingConfig, null, 2), "utf8");
      console.log(`Updated signaling server config for ${name}`);

      // 2️⃣ Replace player.js
      const targetPlayerPath = path.join(
        execDir,
        exeName,
        "Samples",
        "PixelStreaming",
        "WebServers",
        "SignallingWebServer",
        "www",
        "player.js"
      );

      const sourcePlayerPath = path.join(process.cwd(), "public", "player.js");

      if (fs.existsSync(sourcePlayerPath)) {
        fs.copyFileSync(sourcePlayerPath, targetPlayerPath);
        console.log(`Replaced player.js for ${name}`);
      } else {
        console.warn(`Source player.js not found at ${sourcePlayerPath}`);
      }

    } else {
      console.warn(`Signaling server config.json not found for ${name}`);
    }
  } catch (err) {
    console.error(`Failed to update signaling server config for ${name}:`, err.message);
  }

  res.json({ success: true });
});

// Get Child PIDS of Running Unreal Processes
function getChildPIDs(parentPid) {
  return new Promise((resolve, reject) => {
    // Using PowerShell to query child processes
    const command = `powershell -Command "Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${parentPid} } | Select-Object -ExpandProperty ProcessId"`;

    exec(command, (err, stdout, stderr) => {
      if (err) {
        return reject(err);
      }
      if (!stdout.trim()) {
        return reject(new Error("No child processes found"));
      }

      // Convert output to array of numbers
      const pids = stdout
        .trim()
        .split(/\s+/)
        .map(pid => parseInt(pid, 10))
        .filter(pid => !isNaN(pid));

      resolve(pids);
    });
  });
}

// Launch Project
app.post("/api/launch/:name", async (req, res) => {
  const projects = readConfig();
  const project = projects.find((p) => p.name === req.params.name && p.project_type === "local");
  if (!project) return res.status(404).json({ error: "Project not found" });

  let runningInstances = [];
  if (Object.keys(runningInstances).length >= MAX_INSTANCES) {
    return res.status(403).json({ error: "Maximum instances running." });
  }

  if (runningInstances[project.name]) {
    return res.status(400).json({ error: "Instance already running." });
  }

  const exePath = project.exec;
  const exeName = path.basename(exePath, ".exe");
  const signalingBatPath = path.join(
    path.dirname(exePath),
    exeName,
    "Samples",
    "PixelStreaming",
    "WebServers",
    "SignallingWebServer",
    "platform_scripts",
    "cmd",
    "start.bat"
  );

  if (!fs.existsSync(signalingBatPath)) {
    console.error("Signaling server .bat not found at:", signalingBatPath);
    return res.status(500).json({ error: "Signaling server not found for this project." });
  }

  try {
    console.log(`Launching signaling server for ${project.name}`);
    const signalingProc = spawn("cmd.exe", ["/c", "start.bat"], {
      cwd: path.dirname(signalingBatPath),
      stdio: ["ignore", "pipe", "pipe"],
      shell: true,
    });

    signalingProc.stdout.on("data", (data) => {
      console.log(`Signaling stdout for ${project.name}: ${data}`);
    });
    signalingProc.stderr.on("data", (data) => {
      console.error(`Signaling stderr for ${project.name}: ${data}`);
    });
    signalingProc.on("error", (err) => {
      console.error(`Signaling process error for ${project.name}: ${err.message}`);
    });
    signalingProc.on("exit", (code) => {
      console.log(`Signaling process for ${project.name} exited with code ${code}`);
    });
    signalingProc.unref();

    await new Promise((resolve) => setTimeout(resolve, 10000));

    console.log(`Launching Unreal Engine for ${project.name}`);
    const unrealProc = spawn(exePath, [`-PixelStreamingURL=ws://${ipConfig.ip}:${project.sport} -RenderOffScreen`], {
      cwd: path.dirname(exePath),
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });

    unrealProc.stdout.on("data", (data) => {
      console.log(`Unreal stdout for ${project.name}: ${data}`);
    });
    unrealProc.stderr.on("data", (data) => {
      console.error(`Unreal stderr for ${project.name}: ${data}`);
    });
    unrealProc.on("error", (err) => {
      console.error(`Unreal process error for ${project.name}: ${err.message}`);
    });
    unrealProc.on("exit", (code) => {
      console.log(`Unreal process for ${project.name} exited with code ${code}`);
    });
    unrealProc.unref();

    //await new Promise(res => setTimeout(res, 3000));

    let exePID = await getChildPIDs(unrealProc.pid);
    exePID = exePID[0] || null;

    runningInstances[project.name] = {
      process: unrealProc.pid,
      signalingProc: signalingProc.pid,
      exePID: exePID,
      port: project.port,
      sport: project.sport,
      sfport: project.sfport,
    };
    runningInstances = MargeInstances(runningInstances);
    console.log(runningInstances);
    writeRunningInstances(runningInstances);
    console.log(`Launch completed for ${project.name} on port ${project.port}`);
    broadcastStatus();
    res.json({ success: true, port: project.port, ip: ipConfig.ip });
  } catch (err) {
    console.error(`Failed to launch ${project.name}:`, err.message);
    res.status(500).json({ error: `Failed to launch ${project.name}: ${err.message}` });
  }
});

// API: Kill or Close project
app.post("/api/close/:name", async (req, res) => {
  const name = req.params.name;
  const runningInstances = readRunningInstances();
  const instance = runningInstances[name];

  if (!instance) {
    console.warn(`No running instance for ${name}`);
    return res.status(404).json({ error: "Not running" });
  }

  const isRunning = (pid) => {
  try {
      process.kill(pid, 0); // Doesn't kill, just checks
      return true;
    } catch (e) {
      return e.code !== 'ESRCH';
    }
  };

  try {
    if(runningInstances[name]){
        if (isRunning(runningInstances[name].signalingProc)) {
          process.kill(runningInstances[name].signalingProc);
        }

        if (isRunning(runningInstances[name].unrealProcess)) {
          process.kill(runningInstances[name].unrealProcess);
        }

        if (isRunning(runningInstances[name].exePID)) {
          process.kill(runningInstances[name].exePID);
        }
      
        console.log(`Signaling process killed for ${name}`);
        deleteRunningInstance(name);
    }
    
    //broadcastStatus();
    res.status(200).json({ success: true });
  } catch (err) {
    console.error(`Failed to close ${name}:`, err.message);
    res.status(500).json({ error: `Failed to close ${name}: ${err.message}` });
  }
});

// API: Get instance status
app.get("/api/status", (req, res) => {
  const runningInstances = readRunningInstances();
  res.json({
    running: Object.keys(runningInstances),
    limit: MAX_INSTANCES,
  });
});

// WebSocket
const server = app.listen(ipConfig.port, ipConfig.ip, () => {
  console.log(`Server running at http://${ipConfig.ip}:${ipConfig.port}`);
  console.log(process.cwd())
});

const wss = new WebSocket.Server({ server });

wss.on("connection", (ws) => {
  console.log("New WebSocket connection established, clients count:", clients.length + 1);
  clients.push({ ws });

  const runningInstances = readRunningInstances();
  ws.send(
    JSON.stringify({
      type: "status",
      running: Object.keys(runningInstances),
      limit: MAX_INSTANCES,
    })
  );

  ws.on("close", () => {
    console.log("WebSocket connection closed, clients count:", clients.length - 1);
    clients = clients.filter((c) => c.ws !== ws);
  });
});

function broadcastStatus() {
  const runningInstances = readRunningInstances();
  const message = JSON.stringify({
    type: "status",
    running: Object.keys(runningInstances),
    limit: MAX_INSTANCES,
  });
  clients.forEach((c) => {
    if (c.ws.readyState === WebSocket.OPEN) {
      c.ws.send(message);
    }
  });
}

// Global error handling
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err.message);
});
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});