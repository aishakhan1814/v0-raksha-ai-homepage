import crypto from "node:crypto";
import { connectToDatabase, DatabasePersistenceUnavailableError, getPersistentDb } from "../../../../lib/mongodb.ts";
import { authorizeCoordinator } from "../../../../lib/auth.ts";
import { extractScope, isCoordinatorScopeAuthorized, resolveCoordinatorScope } from "../../../../lib/authorization/ownership.ts";
import { ABO_COMPATIBILITY_TABLE } from "../../../../lib/coordination/types.ts";

export async function GET(request: Request) {
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search") || "";
    const bloodType = searchParams.get("bloodType") || "";
    const status = searchParams.get("status") || "";

    const { db } = await connectToDatabase();
    const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
    const effectiveScope = {
      orgId: coordinatorScope.orgId,
      siteId: coordinatorScope.siteId,
      isDemo: Boolean(auth.user.isDemo),
      isSynthetic: Boolean(auth.user.isSynthetic),
    };
    if (!effectiveScope.orgId && !effectiveScope.siteId) {
      return Response.json(
        { success: false, error: "Forbidden: verifiable organization/site scope is required" },
        { status: 403 }
      );
    }

    const query: any = {};

    // 1. Blood Type Filter
    if (bloodType) {
      query.$or = [
        { bloodType: bloodType.trim() },
        { bloodGroup: bloodType.trim() }
      ];
    }

    // 2. Search query (regex matching firstName, lastName, city, phone, email)
    if (search.trim()) {
      const searchRegex = new RegExp(search.trim(), "i");
      
      const searchConditions = [
        { firstName: searchRegex },
        { lastName: searchRegex },
        { name: searchRegex },
        { city: searchRegex },
        { phone: searchRegex },
        { email: searchRegex }
      ];

      if (query.$or) {
        // If bloodType filter already added $or, we combine them using $and
        const existingOr = query.$or;
        delete query.$or;
        query.$and = [
          { $or: existingOr },
          { $or: searchConditions }
        ];
      } else {
        query.$or = searchConditions;
      }
    }

    // 3. Status filter: eligible / deferred
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    if (status) {
      const isEligibleQuery = {
        hasConditions: { $ne: "yes" },
        conditions: { $in: [null, ""] },
        $or: [
          { lastDonated: { $in: ["Never", "", null] } },
          { lastDonated: { $lte: ninetyDaysAgo } }
        ]
      };

      if (status === "eligible") {
        Object.assign(query, isEligibleQuery);
      } else if (status === "deferred") {
        query.$or = [
          { hasConditions: "yes" },
          { conditions: { $nin: [null, ""] } },
          { 
            lastDonated: { 
              $exists: true, 
              $nin: ["Never", "", null], 
              $gt: ninetyDaysAgo 
            } 
          }
        ];
      }
    }

    // Fetch matching donors from MongoDB
    const donors = await db.collection("donors")
      .find(query, {
        projection: {
          donorId: 1,
          donor_id: 1,
          firstName: 1,
          lastName: 1,
          name: 1,
          bloodType: 1,
          bloodGroup: 1,
          city: 1,
          phone: 1,
          email: 1,
          lastDonated: 1,
          lastDonation: 1,
          hasConditions: 1,
          conditions: 1,
          organizationId: 1,
          orgId: 1,
          siteId: 1,
          isDemo: 1,
          isSynthetic: 1,
        }
      })
      .limit(300) // Filter in-scope records safely before capping list
      .toArray();

    const scopedDonors = donors.filter((d: any) =>
      isCoordinatorScopeAuthorized(effectiveScope, extractScope(d))
    );

    // Map to frontend structure
    const mapped = scopedDonors.slice(0, 150).map((d: any) => {
      let calcStatus: "eligible" | "deferred" = "eligible";
      if (d.hasConditions === "yes" || d.conditions) {
        calcStatus = "deferred";
      } else if (d.lastDonated && d.lastDonated !== "Never" && d.lastDonated !== "") {
        const lastDate = new Date(d.lastDonated).getTime();
        const diffMs = Date.now() - lastDate;
        const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
        if (diffMs < ninetyDaysMs) {
          calcStatus = "deferred";
        }
      }

      return {
        id: d.donorId || d.donor_id || d._id.toString(),
        name: d.name || `${d.firstName || ""} ${d.lastName || ""}`.trim() || "Unknown Donor",
        bloodType: d.bloodType || d.bloodGroup || "O+",
        city: d.city || "Hyderabad",
        phone: d.phone || "",
        email: d.email || "",
        lastDonation: d.lastDonated || d.lastDonation || "Never",
        status: calcStatus
      };
    });

    return Response.json({
      success: true,
      donors: mapped
    });

  } catch (err: any) {
    console.error("Error fetching console donors list:", err);
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  const firstName = typeof body?.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body?.lastName === "string" ? body.lastName.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const bloodType = typeof body?.bloodType === "string" ? body.bloodType.trim().toUpperCase() : "";
  const city = typeof body?.city === "string" ? body.city.trim() : "";

  if (!firstName || !lastName || !phone || !bloodType || !city) {
    return Response.json(
      { success: false, error: "Missing required fields (firstName, lastName, phone, bloodType, city)" },
      { status: 400 }
    );
  }
  if (!ABO_COMPATIBILITY_TABLE[bloodType]) {
    return Response.json(
      { success: false, error: `Invalid blood type '${bloodType}'` },
      { status: 400 }
    );
  }

  try {
    const db = await getPersistentDb();
    const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
    if (!coordinatorScope.orgId && !coordinatorScope.siteId) {
      return Response.json(
        { success: false, error: "Forbidden: verifiable organization/site scope is required" },
        { status: 403 }
      );
    }

    const dupQuery: any[] = [{ phone }];
    if (email) dupQuery.push({ email });
    const existing = await db.collection("donors").findOne({ $or: dupQuery });
    if (existing) {
      return Response.json(
        { success: false, error: "A donor with this phone or email is already registered" },
        { status: 409 }
      );
    }

    const donorId = `RKD-${bloodType.replace(/[^A-Z0-9]/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const now = new Date().toISOString();
    const donorRecord = {
      donorId,
      firstName,
      lastName,
      name: `${firstName} ${lastName}`,
      phone,
      ...(email ? { email } : {}),
      bloodType,
      bloodGroup: bloodType,
      city,
      state: typeof body?.state === "string" ? body.state.trim() : "",
      age: Number.isFinite(Number(body?.age)) ? Number(body.age) : null,
      gender: typeof body?.gender === "string" ? body.gender.trim() : "",
      weight: Number.isFinite(Number(body?.weight)) ? Number(body.weight) : null,
      hasConditions: body?.hasConditions === "yes" || body?.hasConditions === true ? "yes" : "no",
      conditions: typeof body?.conditions === "string" ? body.conditions.trim() : "",
      lastDonated: typeof body?.lastDonated === "string" && body.lastDonated.trim() ? body.lastDonated.trim() : "Never",
      consentNotify: body?.consentNotify === true,
      ...(coordinatorScope.orgId ? { organizationId: coordinatorScope.orgId, orgId: coordinatorScope.orgId } : {}),
      ...(coordinatorScope.siteId ? { siteId: coordinatorScope.siteId } : {}),
      ...(auth.user.isDemo === true ? { isDemo: true } : {}),
      ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
      createdByCoordinatorId: auth.user.userId,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection("donors").insertOne(donorRecord);
    if (result?.acknowledged === false) {
      return Response.json({ success: false, error: "Donor registration was not acknowledged" }, { status: 503 });
    }

    return Response.json(
      { success: true, donorId, donor: donorRecord },
      { status: 201 }
    );
  } catch (err: any) {
    if (err instanceof DatabasePersistenceUnavailableError) {
      return Response.json({ success: false, error: "Persistent storage unavailable" }, { status: 503 });
    }
    return Response.json({ success: false, error: "Failed to register donor" }, { status: 500 });
  }
}
