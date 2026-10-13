import { installNetworkIntercept } from "./network-intercept";

installNetworkIntercept(window as unknown as Parameters<typeof installNetworkIntercept>[0]);
