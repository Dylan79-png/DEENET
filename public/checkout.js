const selectedPackageId = sessionStorage.getItem("deenet_selected_package");

const planName = document.getElementById("plan-name");
const planPrice = document.getElementById("plan-price");
const planDuration = document.getElementById("plan-duration");
const checkoutForm = document.getElementById("checkout-form");
const checkoutMessage = document.getElementById("checkout-message");
const payButton = document.getElementById("pay-button");

let selectedPackage = null;

function formatDuration(minutes) {
if (minutes >= 1440 && minutes % 1440 === 0) {
return "${minutes / 1440} day(s)";
}

if (minutes >= 60 && minutes % 60 === 0) {
return "${minutes / 60} hour(s)";
}

return "${minutes} minutes";
}

async function loadSelectedPackage() {
if (!selectedPackageId) {
planName.textContent = "No package selected";
planPrice.textContent = "—";
planDuration.textContent = "Return to the packages page to choose a plan.";
payButton.disabled = true;
return;
}

try {
const response = await fetch("/api/packages");

if (!response.ok) throw new Error("Package request failed");

const packages = await response.json();

selectedPackage = packages.find(
  plan => String(plan.id) === selectedPackageId
);

if (!selectedPackage) {
  throw new Error("Selected package is unavailable");
}

planName.textContent = selectedPackage.name;
planPrice.textContent =
  `KSh ${Number(selectedPackage.price).toFixed(2)}`;
planDuration.textContent =
  formatDuration(Number(selectedPackage.duration_minutes));

} catch (error) {
planName.textContent = "Unable to load package";
planDuration.textContent = "Please return and select an available package.";
payButton.disabled = true;
}
}

function normalizePhone(phone) {
let number = phone.replace(/[\s-]/g, "");

if (number.startsWith("+254")) {
number = "0" + number.slice(4);
} else if (number.startsWith("254")) {
number = "0" + number.slice(3);
}

return number;
}

checkoutForm.addEventListener("submit", async event => {
event.preventDefault();

if (!selectedPackage) {
checkoutMessage.textContent = "Please select a valid package first.";
return;
}

const phoneInput = document.getElementById("phone");
const phone = normalizePhone(phoneInput.value.trim());

if (!/^07\d{8}$/.test(phone) && !/^01\d{8}$/.test(phone)) {
checkoutMessage.textContent =
"Enter a valid Kenyan mobile number, for example 07XXXXXXXX.";
return;
}

checkoutMessage.textContent =
"Your number is valid. Payment processing will be connected in the next step.";
});

loadSelectedPackage();
