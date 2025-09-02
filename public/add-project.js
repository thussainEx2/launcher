// public/add-project.js

  function showCopyingPopup(text) {
    document.getElementById("copying-text").innerText = text;
    document.getElementById("copying-popup").style.display = "flex";
  }

  function hideCopyingPopup() {
    document.getElementById("copying-popup").style.display = "none";
  }
document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("addProjectForm"); // ✅ Correct ID
  const message = document.createElement("div");
  form.appendChild(message);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showCopyingPopup("Adding Project")
    const formData = new FormData(form); // automatically gets name, exec, image

    const name = formData.get("name").trim();
    const exec = formData.get("exec").trim();
    const file = formData.get("image");

    if (!name || !exec || !file) {
      message.textContent = "Please fill all fields and choose an image.";
      message.style.color = "red";
      return;
    }

    const allowedTypes = ["image/jpeg", "image/jpg", "image/png"];
    if (!allowedTypes.includes(file.type)) {
      message.textContent = "Only JPG, JPEG, or PNG files are allowed.";
      message.style.color = "red";
      return;
    }

    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();

      if (data.success) {
        message.textContent = "✅ Project added successfully!";
        message.style.color = "green";
        form.reset();
        hideCopyingPopup();
      } else {
        message.textContent = data.error || "Something went wrong.";
        message.style.color = "red";
        hideCopyingPopup();
      }
    } catch (err) {
      console.error("Upload error:", err);
      message.textContent = "Failed to upload project.";
      message.style.color = "red";
      hideCopyingPopup();
    }
  });
});

const execPathInput = document.getElementById("execPath");
const browseExecBtn = document.getElementById("browseExec");
const execFilePicker = document.getElementById("execFilePicker");

browseExecBtn.addEventListener("click", () => {
  execFilePicker.click();
});

execFilePicker.addEventListener("change", () => {
  if (execFilePicker.files.length > 0) {
    // Show file path in text box
    const path = execFilePicker.files[0].path || execFilePicker.files[0].name;
    execPathInput.value = "D:/Projects/" + path.split(".")[0] + "/" + path;
  }
});
