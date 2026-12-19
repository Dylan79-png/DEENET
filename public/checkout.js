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
    const d = minutes / 1440;
    return `${d} day${d === 1 ? "" : "s"}`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} hour${h === 1 ? "" : "s"}`;
  }
  return `${minutes} minutes`;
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

async function monitorPayment(paymentId) {
checkoutMessage.textContent =
"Waiting for Safaricom to process your payment...";

const deadline = Date.now() + 120000;

while (Date.now() < deadline) {
await new Promise(resolve => setTimeout(resolve, 5000));

try {
  // First check DEENET's payment record.
  const response = await fetch(
    `/api/payments/${encodeURIComponent(paymentId)}/status`,
    { cache: "no-store" }
  );

  if (!response.ok) continue;

  const payment = await response.json();

  if (payment.status === "paid") {
    checkoutMessage.textContent =
      "Payment verified! Your subscription has been activated.";
    payButton.textContent = "Payment successful";
    return;
  }

  if (payment.status === "failed") {
    checkoutMessage.textContent =
      "Payment failed or was cancelled. You can try again.";
    payButton.disabled = false;
    payButton.textContent = "Try again";
    paymentInProgress = false;
    return;
  }

  if (payment.status === "review") {
    checkoutMessage.textContent =
      "Your payment needs administrator review. Please contact DEENET.";
    return;
  }

  // Ask Safaricom directly about pending transactions.
  if (["pending", "callback_received"].includes(payment.status)) {
    const verification = await fetch(
      `/api/payments/${encodeURIComponent(paymentId)}/verify`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        }
      }
    );

    const result = await verification.json();

    if (result.status === "paid") {
      checkoutMessage.textContent =
        "Payment verified! Your subscription has been activated.";
      payButton.textContent = "Payment successful";
      return;
    }

    if (result.status === "failed") {
      checkoutMessage.textContent =
        result.message || "Payment was unsuccessful.";
      payButton.disabled = false;
      payButton.textContent = "Try again";
      paymentInProgress = false;
      return;
    }

    checkoutMessage.textContent =
      "Still checking your payment. Please wait...";
  }

} catch (error) {
  checkoutMessage.textContent =
    "Connection interrupted. Retrying payment check...";
}

}

checkoutMessage.textContent =
"Confirmation is taking longer than expected. Please don't pay again yet. Your transaction may still be processing.";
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
checkoutMessage.textContent = "Contacting DEENET payment server...";

try {
const response = await fetch("/api/payments/stkpush", {
method: "POST",
headers: { "Content-Type": "application/json" },
body: JSON.stringify({
packageId: selectedPackage.id,
phone
})
});

const result = await response.json();

if (!response.ok || !result.success) {
  throw new Error(result.error || "Payment request failed.");
}

if (!result.paymentId) {
  throw new Error("Payment reference was not returned.");
}

payButton.textContent = "Payment request sent";

await monitorPayment(result.paymentId);

} catch (error) {
checkoutMessage.textContent = error.message;
payButton.disabled = false;
payButton.textContent = "Try again";
paymentInProgress = false;
}
});

loadSelectedPackage();
