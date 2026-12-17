const selectedPackageId = sessionStorage.getItem("deenet_selected_package");

const planName = document.getElementById("plan-name");
const planPrice = document.getElementById("plan-price");
const planDuration = document.getElementById("plan-duration");
const checkoutForm = document.getElementById("checkout-form");
const checkoutMessage = document.getElementById("checkout-message");
const payButton = document.getElementById("pay-button");

let selectedPackage = null;
let paymentInProgress = false;

function formatDuration(minutes) {
if (minutes >= 1440 && minutes % 1440 === 0) {
return "${minutes / 1440} day(s)";
}

if (minutes >= 60 && minutes % 60 === 0) {
return "${minutes / 60} hour(s)";
}

return "${minutes} minutes";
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

async function loadSelectedPackage() {
if (!selectedPackageId) {
planName.textContent = "No package selected";
planDuration.textContent = "Return to packages and choose a plan.";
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

if (!selectedPackage) throw new Error("Package unavailable");

planName.textContent = selectedPackage.name;
planPrice.textContent =
  `KSh ${Number(selectedPackage.price).toFixed(2)}`;
planDuration.textContent =
  formatDuration(Number(selectedPackage.duration_minutes));

} catch (error) {
planName.textContent = "Unable to load package";
planDuration.textContent = "Please return and select another package.";
payButton.disabled = true;
}
}

checkoutForm.addEventListener("submit", async event => {
event.preventDefault();

if (paymentInProgress || !selectedPackage) return;

const phone = normalizePhone(
document.getElementById("phone").value.trim()
);

if (!/^0[17]\d{8}$/.test(phone)) {
checkoutMessage.textContent =
"Enter a valid Kenyan number, for example 0712345678.";
return;
}

paymentInProgress = true;
payButton.disabled = true;
payButton.textContent = "Sending payment request...";
checkoutMessage.textContent =
"Contacting the DEENET payment server...";

try {
const response = await fetch("/api/payments/stkpush", {
method: "POST",
headers: {
"Content-Type": "application/json"
},
body: JSON.stringify({
packageId: selectedPackage.id,
phone
})
});

const result = await response.json();

if (!response.ok || !result.success) {
  throw new Error(result.error || "Payment request failed.");
}

checkoutMessage.textContent =
  "Payment prompt requested. Check your phone and follow the M-PESA instructions.";

payButton.textContent = "Payment request sent";

} catch (error) {
checkoutMessage.textContent = error.message;
payButton.disabled = false;
payButton.textContent = "Try again";
paymentInProgress = false;
}
});

loadSelectedPackage();
