const User = require('../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const admin = require('firebase-admin');
const Student = require('../models/Student');

// Initialize Firebase Admin - Primary Project
let secondaryAdminApp;
let tertiaryAdminApp;
if (!admin.apps.length) {
    admin.initializeApp({
        credential: admin.credential.cert({
            project_id: process.env.FIREBASE_PROJECT_ID,
            client_email: process.env.FIREBASE_CLIENT_EMAIL,
            private_key: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
        }),
    });
    console.log('[Firebase] Primary admin app initialized:', process.env.FIREBASE_PROJECT_ID);
}

// Initialize Firebase Admin - Secondary Project
try {
    if (process.env.FIREBASE_PROJECT_ID_2 && process.env.FIREBASE_CLIENT_EMAIL_2 && process.env.FIREBASE_PRIVATE_KEY_2) {
        const existingApp2 = admin.apps.find(app => app.name === 'app2');
        if (!existingApp2) {
            secondaryAdminApp = admin.initializeApp({
                credential: admin.credential.cert({
                    project_id: process.env.FIREBASE_PROJECT_ID_2,
                    client_email: process.env.FIREBASE_CLIENT_EMAIL_2,
                    private_key: process.env.FIREBASE_PRIVATE_KEY_2.replace(/\\n/g, '\n'),
                }),
            }, 'app2');
            console.log('[Firebase] Secondary admin app initialized:', process.env.FIREBASE_PROJECT_ID_2);
        } else {
            secondaryAdminApp = existingApp2;
            console.log('[Firebase] Secondary admin app reused:', process.env.FIREBASE_PROJECT_ID_2);
        }
    } else {
        console.warn('[Firebase] Secondary project env vars missing — only primary project active.');
    }
} catch (initErr) {
    console.error('[Firebase] Failed to initialize secondary admin app:', initErr.message);
}

// Initialize Firebase Admin - Tertiary Project
try {
    if (process.env.FIREBASE_PROJECT_ID_3 && process.env.FIREBASE_CLIENT_EMAIL_3 && process.env.FIREBASE_PRIVATE_KEY_3) {
        const existingApp3 = admin.apps.find(app => app.name === 'app3');
        if (!existingApp3) {
            tertiaryAdminApp = admin.initializeApp({
                credential: admin.credential.cert({
                    project_id: process.env.FIREBASE_PROJECT_ID_3,
                    client_email: process.env.FIREBASE_CLIENT_EMAIL_3,
                    private_key: process.env.FIREBASE_PRIVATE_KEY_3.replace(/\\n/g, '\n'),
                }),
            }, 'app3');
            console.log('[Firebase] Tertiary admin app initialized:', process.env.FIREBASE_PROJECT_ID_3);
        } else {
            tertiaryAdminApp = existingApp3;
            console.log('[Firebase] Tertiary admin app reused:', process.env.FIREBASE_PROJECT_ID_3);
        }
    } else {
        console.warn('[Firebase] Tertiary project env vars missing — Firebase-3 admin inactive.');
    }
} catch (initErr) {
    console.error('[Firebase] Failed to initialize tertiary admin app:', initErr.message);
}
// Generate JWT
const generateToken = (id, role) => {
    return jwt.sign({ id, role }, process.env.JWT_SECRET, {
        expiresIn: '30d',
    });
};

// @desc    Register new user
// @route   POST /api/auth/register
// @access  Public (for initial setup) / Admin
const registerUser = async (req, res) => {
    const { username, email, password, role, name } = req.body;

    if (!name || !password || (!username && !email)) {
        return res.status(400).json({ message: 'Please add all fields' });
    }

    // Check if user exists
    const userExists = await User.findOne({
        $or: [
            { username: username || 'nonexistent_placeholder' },
            { email: email || 'nonexistent_placeholder' }
        ]
    });

    if (userExists) {
        return res.status(400).json({ message: 'User already exists' });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create user
    const user = await User.create({
        name,
        username,
        email,
        password: hashedPassword,
        role
    });

    if (user) {
        // If student, check if they need approval (they always do on self-registration)
        const token = generateToken(user._id, user.role);
        res.status(201).json({
            _id: user.id,
            name: user.name,
            email: user.email,
            username: user.username,
            role: user.role,
            status: user.role === 'student' ? 'Pending' : 'Approved',
            token: token
        });
    } else {
        res.status(400).json({ message: 'Invalid user data' });
    }
};

// @desc    Authenticate a user
// @route   POST /api/auth/login
// @access  Public
const loginUser = async (req, res) => {
    const { username, email, password } = req.body;

    // Faculty logs in with username, Student with email
    let user;
    if (username) {
        user = await User.findOne({ username });
    } else if (email) {
        user = await User.findOne({ email });
    }

    if (user && (await bcrypt.compare(password, user.password))) {
        // Block disabled accounts
        if (user.isActive === false) {
            return res.status(403).json({ message: 'Account disabled. Please contact administrator.' });
        }

        // If student, check if approved or job done
        let courseCompleted = false;
        let jobDone = false;

        if (user.role === 'student') {
            const studentProfile = await Student.findOne({ email: user.email });
            if (studentProfile) {
                if (studentProfile.jobDone) {
                    return res.status(403).json({ message: 'Account disabled.' });
                }
                if (studentProfile.status === 'Pending') {
                    return res.status(200).json({
                        _id: user.id,
                        name: user.name,
                        username: user.username,
                        email: user.email,
                        role: user.role,
                        status: 'Pending',
                        token: generateToken(user._id, user.role),
                        message: 'Your account is pending CDMI approval.'
                    });
                }
                courseCompleted = studentProfile.courseCompleted || false;
                jobDone = studentProfile.jobDone || false;
            }
        }

        res.json({
            _id: user.id,
            name: user.name,
            username: user.username,
            email: user.email,
            role: user.role,
            courseCompleted,
            jobDone,
            token: generateToken(user._id, user.role)
        });
    } else {
        res.status(400).json({ message: 'Invalid credentials' });
    }
};

// @desc    Authenticate with Google
// @route   POST /api/auth/google
// @access  Public
const googleLogin = async (req, res) => {
    const { token } = req.body;

    try {
        let decodedToken;
        const decodedJWT = jwt.decode(token);
        const audience = decodedJWT ? decodedJWT.aud : null;

        console.log('[googleLogin] Token audience (project):', audience);
        console.log('[googleLogin] Project1 ID:', process.env.FIREBASE_PROJECT_ID);
        console.log('[googleLogin] Project2 ID:', process.env.FIREBASE_PROJECT_ID_2);
        console.log('[googleLogin] Project3 ID:', process.env.FIREBASE_PROJECT_ID_3);
        console.log('[googleLogin] secondaryAdminApp exists:', !!secondaryAdminApp);
        console.log('[googleLogin] tertiaryAdminApp exists:', !!tertiaryAdminApp);

        const firebaseApps = [
            { id: 1, projectId: process.env.FIREBASE_PROJECT_ID, app: admin.app() },
            secondaryAdminApp ? { id: 2, projectId: process.env.FIREBASE_PROJECT_ID_2, app: secondaryAdminApp } : null,
            tertiaryAdminApp ? { id: 3, projectId: process.env.FIREBASE_PROJECT_ID_3, app: tertiaryAdminApp } : null,
        ].filter(Boolean);

        // Try the matching audience project first, then fall back across remaining projects (newest first)
        const orderedApps = [
            ...firebaseApps.filter(entry => audience && entry.projectId === audience),
            ...firebaseApps.filter(entry => !audience || entry.projectId !== audience).reverse(),
        ];

        let lastVerifyError;
        for (const entry of orderedApps) {
            try {
                decodedToken = await entry.app.auth().verifyIdToken(token);
                console.log(`[googleLogin] Verified with Project ${entry.id}`);
                break;
            } catch (verifyErr) {
                lastVerifyError = verifyErr;
                console.warn(`[googleLogin] Project ${entry.id} verification failed:`, verifyErr.message);
            }
        }

        if (!decodedToken) {
            throw lastVerifyError || new Error('No Firebase admin app could verify token');
        }

        const { email, name, uid: googleId } = decodedToken;

        // Check if user exists (Student or Faculty/Admin)
        let user = await User.findOne({ email });

        if (user) {
            if (user.isActive === false) {
                return res.status(403).json({ message: 'Account disabled. Please contact administrator.' });
            }

            let courseCompleted = false;
            let jobDone = false;

            if (user.role === 'student') {
                // If it's a student, check their Student profile status
                const studentProfile = await Student.findOne({ email });

                if (!studentProfile) {
                    // Profile missing but User exists? Redirect to registration.
                    return res.status(200).json({
                        status: 'requires_registration',
                        email,
                        name,
                        googleId
                    });
                }

                if (studentProfile.jobDone) {
                    return res.status(403).json({ message: 'Account disabled.' });
                }

                if (studentProfile.status === 'Pending') {
                    return res.status(200).json({
                        _id: user.id,
                        name: user.name,
                        username: user.username,
                        email: user.email,
                        role: user.role,
                        status: 'Pending',
                        token: generateToken(user._id, user.role),
                        message: 'Your account is pending CDMI approval.'
                    });
                }

                courseCompleted = studentProfile.courseCompleted || false;
                jobDone = studentProfile.jobDone || false;
            }

            // User exists and is approved (or is faculty/admin), log them in
            return res.json({
                _id: user.id,
                name: user.name,
                username: user.username,
                email: user.email,
                role: user.role,
                courseCompleted,
                jobDone,
                token: generateToken(user._id, user.role)
            });
        } else {
            // User does not exist, requires registration
            return res.status(200).json({
                status: 'requires_registration',
                email,
                name,
                googleId
            });
        }
    } catch (error) {
        console.error('Firebase verification error:', error);
        res.status(401).json({ message: 'Invalid Firebase Token' });
    }
};

// @desc    Register new student via Google
// @route   POST /api/auth/google/register
// @access  Public
const googleRegister = async (req, res) => {
    const { email, name, googleId, password, batchTime, contact, parentContact, courseId, facultyId } = req.body;

    if (!email || !name || !googleId || !batchTime || !contact || !parentContact || !courseId || !facultyId) {
        return res.status(400).json({ message: 'Please provide all required fields' });
    }

    try {
        // Check if student profile already exists
        let studentExists = await Student.findOne({ email });
        if (studentExists) {
            return res.status(400).json({ message: 'Student profile already exists' });
        }

        // Check if user record exists
        let user = await User.findOne({ email });

        // Hash password if provided
        let hashedPassword;
        const salt = await bcrypt.genSalt(10);
        if (password) {
            hashedPassword = await bcrypt.hash(password, salt);
        } else if (user) {
            hashedPassword = user.password;
        } else {
            const randomPassword = Math.random().toString(36).slice(-8) + Math.random().toString(36).slice(-8);
            hashedPassword = await bcrypt.hash(randomPassword, salt);
        }

        if (user) {
            // Update existing user to ensure profile data matches
            user.name = name;
            user.password = hashedPassword;
            user.role = 'student';
            await user.save();
        } else {
            // Create User for Login
            user = await User.create({
                name,
                email,
                username: email,
                password: hashedPassword,
                role: 'student'
            });
        }

        // Create Student Profile as Pending
        await Student.create({
            name,
            email,
            password: hashedPassword,
            batchTime,
            contact,
            parentContact: parentContact || '',
            courseId,
            facultyId,
            googleId,
            status: 'Pending',
            allowedLanguageIds: [] // Can be updated by faculty later if needed, or derived from course
        });

        // Return pending status and token so frontend can poll
        res.status(201).json({
            _id: user.id,
            name: user.name,
            email: user.email,
            username: user.username,
            role: user.role,
            status: 'Pending',
            token: generateToken(user._id, user.role),
            message: 'Registration successful. Waiting for CDMI approval.'
        });

    } catch (error) {
        console.error('Google register error:', error);
        res.status(500).json({ message: error.message });
    }
};

// @desc    Get current user profile
// @route   GET /api/auth/profile
// @access  Private
const getProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('-password');
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        let status = 'Approved';
        let courseCompleted = false;
        let jobDone = false;
        if (user.role === 'student') {
            const studentProfile = await Student.findOne({ email: user.email });
            if (studentProfile) {
                status = studentProfile.status;
                courseCompleted = studentProfile.courseCompleted || false;
                jobDone = studentProfile.jobDone || false;
            }
        }

        res.json({
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            status,
            courseCompleted,
            jobDone
        });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Internal function to seed admin
const seedAdmin = async () => {
    try {
        const adminEmail = 'admin@gmail.com';
        const adminExists = await User.findOne({ email: adminEmail });

        if (!adminExists) {
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash('admin', salt);

            await User.create({
                name: 'Admin',
                username: 'admin',
                email: adminEmail,
                password: hashedPassword,
                role: 'admin'
            });
            console.log('Default Admin Account Created: admin@gmail.com / admin');
        }
    } catch (error) {
        console.error('Error seeding admin:', error);
    }
};

// Internal function to seed default faculty
const seedDefaultFaculty = async () => {
    try {
        const facultyEmail = 'krushi@gmail.com';
        const facultyExists = await User.findOne({ email: facultyEmail });

        if (!facultyExists) {
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash('krushi.workbook.5503', salt);

            await User.create({
                name: 'krushi',
                username: 'krushi',
                email: facultyEmail,
                password: hashedPassword,
                role: 'faculty'
            });
            console.log('Default Faculty Account Created: krushi@gmail.com / username: krushi');
        }
    } catch (error) {
        console.error('Error seeding default faculty:', error);
    }
};

// @desc    Check if an email exists in MongoDB and determine Firebase project
// @route   POST /api/auth/check-email
// @access  Public
const checkEmail = async (req, res) => {
    const { email } = req.body;
    if (!email) {
        return res.status(400).json({ message: 'Email is required' });
    }
    try {
        const targetEmail = email.trim().toLowerCase();
        const user = await User.findOne({ email: targetEmail });
        
        let firebaseProject = null;

        if (user) {
            const appsToCheck = [
                { id: 1, app: admin.app() },
                secondaryAdminApp ? { id: 2, app: secondaryAdminApp } : null,
                tertiaryAdminApp ? { id: 3, app: tertiaryAdminApp } : null,
            ].filter(Boolean);

            for (const entry of appsToCheck) {
                try {
                    await entry.app.auth().getUserByEmail(targetEmail);
                    firebaseProject = entry.id;
                    break;
                } catch {
                    // Not in this Firebase project, check next
                }
            }

            if (!firebaseProject) {
                firebaseProject = 1; // Default fallback if missing from all
            }
        }

        res.json({ exists: !!user, firebaseProject });
    } catch (error) {
        console.error('Check email error:', error);
        res.status(500).json({ message: 'Server error' });
    }
};

module.exports = {
    registerUser,
    loginUser,
    googleLogin,
    googleRegister,
    getProfile,
    seedAdmin,
    seedDefaultFaculty,
    checkEmail
};
