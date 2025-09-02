document.addEventListener("DOMContentLoaded", async () => {
  const projectGrid = document.getElementById("projects");
  const cloudprojectGrid = document.getElementById("cloud-projects");
  const instanceWarning = document.getElementById("instanceWarning");

  let serverIp = "localhost";
  let serverPort = 3000;
  try {
    const ipRes = await fetch("/api/ip-config");
    const ipConfig = await ipRes.json();
    serverIp = ipConfig.ip || "localhost";
    serverPort = ipConfig.port || 3000;
    console.log(`index.js: Loaded server IP: ${serverIp}:${serverPort}`);
  } catch (err) {
    console.error("index.js: Error loading ip-config:", err);
  }

  window.SERVER_IP = serverIp;
  window.SERVER_PORT = serverPort;

  async function loadProjects() {
    try {
      const [projectsRes, statusRes] = await Promise.all([
        fetch("/api/projects"),
        fetch("/api/status"),
      ]);
      const localprojects = await projectsRes.json();
      const status = await statusRes.json();

      instanceWarning.style.display =
        status.running.length >= 2 ? "block" : "none";
      if (!Array.isArray(localprojects))
        throw new Error("Projects data is not an array");

      // Build a map of base projects and their children
      console.log("Before");
      const projects = localprojects.filter(proj => proj.project_type === "local");
      const projectMap = {};
      projects.forEach((proj) => {
        if (proj.parent) {
          if (!projectMap[proj.parent])
            projectMap[proj.parent] = { children: [] };
          projectMap[proj.parent].children.push(proj);
        } else {
          projectMap[proj.name] = { base: proj, children: [] };
        }
      });

      // Render only base projects
      projectGrid.innerHTML = Object.values(projectMap)
        .map((group) => {
          if (!group.base) return "";

          const base = group.base;
          const isBaseRunning = status.running.includes(base.name);
          const isDisabled = status.running.length >= 2 && !isBaseRunning;
          let deleteProjectName = base.name;

          let launchIndex = 1;
          let buttonsHTML = `
          <button 
            id="project-btn-${base.name}" 
            onclick="${
              isBaseRunning
                ? `closeProject('${base.name}')`
                : `launchProject('${base.name}')`
            }"
            style="color:#8cc1d1;"
            ${isDisabled ? "disabled" : ""}
          >
            ${isBaseRunning ? `Close ${launchIndex}` : `Launch ${launchIndex}`}
          </button>
        `;

          // Child launch buttons
          group.children.forEach((child) => {
            launchIndex++;
            const isChildRunning = status.running.includes(child.name);
            const isChildDisabled =
              status.running.length >= 2 && !isChildRunning;
            buttonsHTML += `
            <button 
              id="project-btn-${child.name}" 
              onclick="${
                isChildRunning
                  ? `closeProject('${child.name}')`
                  : `launchProject('${child.name}')`
              }"
              ${isChildDisabled ? "disabled" : ""}
            >
              ${
                isChildRunning
                  ? `Close ${launchIndex}`
                  : `Launch ${launchIndex}`
              }
            </button>
          `;
          });

          return `
            <div class="project-card">
            <img src="${base.image}" alt="${base.name}" />
            <h3>${base.name}</h3>
            <div class="buttons">
            ${buttonsHTML}
            <button onclick="duplicateProject('${base.name}')">
              <img src="../images/icon_copy.svg" width="14" alt="icon" />
               
              </button>
              <button class="close-btn" onclick="deleteProject('${deleteProjectName}', '${base.project_type}')">
              <img src="../images/icon_delete.svg" height="14" alt="icon" />
              </button>
              </div>
            </div>
          `;
          //
          // ${buttonsHTML}
        })
        .join("");
    } catch (err) {
      console.error("index.js: Error loading projects:", err);
      alert("Failed to load projects");
    }
  }

  await loadProjects();


  async function loadCloudProjects() {
  try {
    const projectsRes = await fetch("/api/projects");
    let projects = await projectsRes.json();

    if (!Array.isArray(projects))
      throw new Error("Projects data is not an array");

    // Keep only cloud projects
    projects = projects.filter((proj) => proj.project_type === "cloud");

    // Render simple cards with Launch + Delete buttons
    cloudprojectGrid.innerHTML = projects
      .map((proj) => {
        return `
          <div class="project-card">
            <img src="${proj.image}" alt="${proj.name}" />
            <h3>${proj.name}</h3>
            <div class="buttons">
              <button style="color: #8cc1d1;" onclick="window.open('${proj.exec}', '_blank')">
                Launch
              </button>
              <button class="close-btn" onclick="deleteProject('${proj.name}', '${proj.project_type}')">
                <img src="../images/icon_delete.svg" height="14" alt="icon" />
              </button>
            </div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    console.error("index.js: Error loading cloud projects:", err);
    alert("Failed to load cloud projects");
  }
}

await loadCloudProjects();

  const ws = new WebSocket(`ws://${serverIp}:${serverPort}`);
  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === "status") {
        console.log("index.js: Received WebSocket status update:", data);
        loadProjects();
      }
    } catch (err) {
      console.error("index.js: WebSocket message error:", err);
    }
  };
  ws.onclose = () => {
    console.log("index.js: WebSocket closed, attempting to reconnect in 2s");
    setTimeout(() => {
      const newWs = new WebSocket(`ws://${serverIp}:${serverPort}`);
      newWs.onmessage = ws.onmessage;
      newWs.onclose = ws.onclose;
    }, 2000);
  };
});

function showCopyingPopup(text) {
  document.getElementById("copying-text").innerText = text;
  document.getElementById("copying-popup").style.display = "flex";
}

function hideCopyingPopup() {
  document.getElementById("copying-popup").style.display = "none";
}

async function duplicateProject(projectName) {
  showCopyingPopup(`Copying ${projectName}...`);

  try {
    const res = await fetch("/api/projects/duplicate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: projectName }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to duplicate");

    hideCopyingPopup();
    window.location.reload(); // Refresh list
  } catch (err) {
    hideCopyingPopup();
    if (err.message == "Duplicate folder already exists") {
      alert(`A Duplicate Project Already Exists`);
    } else alert(`Failed to duplicate project: ${err.message}`);
  }
}

async function launchProject(name) {
  const button = document.getElementById(`project-btn-${name}`);
  try {
    button.textContent = "Launching...";
    button.disabled = true;

    console.log(`index.js: Launching ${name}`);
    const res = await fetch(`/api/launch/${name}`, { method: "POST" });
    const data = await res.json();

    if (data.error) {
      console.error(`index.js: Launch failed for ${name}:`, data.error);
      alert(data.error);
      button.textContent = "Launch";
      button.disabled = false;
    } else {
      const url = `http://${window.SERVER_IP}:${data.port}?project=${name}&HoveringMouse=true`;
      console.log(`index.js: Opening ${url}`);
      window.open(url, "_blank");

      // Toggle button to close mode
      button.textContent = "Close";
      button.onclick = () => closeProject(name);
      button.disabled = false;
    }
  } catch (err) {
    console.error(`index.js: Failed to launch ${name}:`, err);
    alert("Failed to launch project");
    button.textContent = "Launch";
    button.disabled = false;
  }
}

async function closeProject(name) {
  const button = document.getElementById(`project-btn-${name}`);
  try {
    button.textContent = "Closing...";
    button.disabled = true;

    console.log(`index.js: Closing ${name}`);
    const res = await fetch(`/api/close/${name}`, { method: "POST" });
    const data = await res.json();

    if (res.status === 200) {
      console.log(`index.js: Closed ${name}`);
      // Toggle button to launch mode
      //button.textContent = "Launch";
      //button.onclick = () => launchProject(name);
      //await loadProjects();
      window.location.reload();
      button.disabled = false;
    } else {
      console.error(`index.js: Close failed for ${name}:`, data.error);
      alert(`Failed to close project: ${data.error}`);
      button.textContent = "Close";
      button.disabled = false;
    }
  } catch (err) {
    console.error(`index.js: Failed to close ${name}:`, err);
    alert("Failed to close project");
    button.textContent = "Close";
    button.disabled = false;
  }
}

async function deleteProject(name, project_type) {
  showCopyingPopup(`Deleting ${name} (${project_type})...`);

  const button = document.querySelector(
    `.close-btn[onclick="deleteProject('${name}', '${project_type}')"]`
  );

  try {
    if (!confirm(`Are you sure you want to delete project ${name} (${project_type})?`)) {
      hideCopyingPopup();
      return;
    }

    if (button) button.disabled = true;
    console.log(name)
    console.log(project_type)

    console.log(`index.js: Deleting project ${name} (${project_type})`);

    const res = await fetch(`/api/delete/${project_type.split()}/${name}`, { method: "DELETE" });
    const data = await res.json();

    if (res.status === 200 && data.success) {
      console.log(`index.js: Deleted project ${name} (${project_type})`);
      window.location.reload();
    } else {
      console.error(`index.js: Delete failed for ${name} (${project_type}):`, data.error);
      alert(`Failed to delete: ${data.error}`);
      if (button) button.disabled = false;
    }
  } catch (err) {
    console.error(`index.js: Failed to delete ${name} (${project_type}):`, err);
    alert("Failed to delete project");
    if (button) button.disabled = false;
  } finally {
    hideCopyingPopup();
  }
}


async function closeAllProjects() {
  try {
    if (!confirm("Are you sure you want to close all running projects?")) {
      return;
    }

    console.log("index.js: Closing all running projects");
    const res = await fetch("/api/close-all-instances", { method: "POST" });

    let data;
    try {
      data = await res.json();
    } catch (jsonErr) {
      console.error("Failed to parse JSON response:", jsonErr);
      alert("Failed to parse server response.");
      return;
    }
    
    if (res.ok) {
      console.log("index.js: All running projects closed");
      window.location.reload();
    } else {
      console.error("index.js: Failed to close all projects:", data.error);
      alert(`Failed to close all projects: ${data.error}`);
    }
  } catch (err) {
    console.error("index.js: Network or fetch failure:", err);
    alert(err);
  }
}
