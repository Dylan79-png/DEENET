const packageList = document.getElementById("package-list");

async function loadPackages() {
try {
const response = await fetch("/api/packages");

if (!response.ok) {
  throw new Error("Could not load packages");
}

const packages = await response.json();

if (!packages.length) {
  packageList.innerHTML = "<p>No packages are currently available.</p>";
  return;
}

packageList.innerHTML = packages.map(plan => `
  <article class="package-card">
    <p>DEENET INTERNET PLAN</p>
    <h3>${escapeHTML(plan.name)}</h3>
    <div class="price">KSh ${Number(plan.price).toFixed(0)}</div>
    <p>Duration: ${formatDuration(plan.duration_minutes)}</p>
    <button type="button" onclick="selectPackage(${Number(plan.id)})">
      Choose package →
    </button>
  </article>
`).join("");

} catch (error) {
packageList.innerHTML =
"<p>Packages could not load. Please reconnect to the DEENET network and try again.</p>";
}
}

function formatDuration(minutes) {
if (minutes >= 1440 && minutes % 1440 === 0) {
const days = minutes / 1440;
return "${days} day${days === 1 ? "" : "s"}";
}

if (minutes >= 60 && minutes % 60 === 0) {
const hours = minutes / 60;
return "${hours} hour${hours === 1 ? "" : "s"}";
}

return "${minutes} minutes";
}

function escapeHTML(value) {
return String(value).replace(/[&<>"']/g, character => ({
"&": "&",
"<": "<",
">": ">",
'"': """,
"'": "'"
})[character]);
}

function selectPackage(packageId) {
  const selected = Number(packageId);

  if (!Number.isInteger(selected) || selected < 1) {
    alert("Invalid package selection.");
    return;
  }

  sessionStorage.setItem(
    "deenet_selected_package",
    String(selected)
  );

  window.location.href = "checkout.html";
}

document.getElementById("voucher-form").addEventListener("submit", event => {
event.preventDefault();

const code = document.getElementById("voucher-code").value.trim();
const message = document.getElementById("voucher-message");

if (!code) {
message.textContent = "Please enter your voucher code.";
return;
}

message.textContent =
"Voucher redemption will be activated in the next development stage.";
});

loadPackages();
